#include "Readable.hpp"
#include "SnapshotJSON.hpp"
#include "GhostCore.h"
#include <algorithm>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace ghost::readable {
namespace {
using Text = std::string;

// A C integer type. An unknown type is one the pass does not reason about,
// such as a vector or the result of an operation GHOST does not model.
struct Type {
  unsigned bits = 0;
  bool sign = false;
  bool known() const { return bits != 0; }
  bool operator==(const Type &) const = default;
};
constexpr Type intType{32, true}, u64Type{64, false};

std::optional<Type> named(const Text &name) {
  for (unsigned bits : {8u, 16u, 32u, 64u, 128u})
    for (bool sign : {false, true})
      if (name == Text(sign ? "int" : "uint") + std::to_string(bits) + "_t")
        return Type{bits, sign};
  return std::nullopt;
}
Text spell(Type t) { return Text(t.sign ? "int" : "uint") + std::to_string(t.bits) + "_t"; }
Type promoted(Type t) { return t.known() && t.bits < 32 ? intType : t; }
// The usual arithmetic conversions.
Type common(Type a, Type b) {
  if (!a.known() || !b.known())
    return {};
  a = promoted(a), b = promoted(b);
  if (a.bits != b.bits)
    return a.bits > b.bits ? a : b;
  return {a.bits, a.sign && b.sign};
}

struct Node;
using Tree = std::shared_ptr<const Node>;
struct Node {
  enum Kind { number, name, call, cast, load, unary, binary, choice } kind;
  Type type;
  Text text;           // name, whole call, or operator
  std::vector<Tree> of;
  uint64_t value = 0;  // two's complement when the type is signed
  bool plain = false;  // a number written without a suffix
};
Tree make(Node n) { return std::make_shared<const Node>(std::move(n)); }

bool compares(const Text &op) {
  return op == "==" || op == "!=" || op == "<" || op == "<=" || op == ">" || op == ">=";
}
bool bitwise(const Text &op) { return op == "&" || op == "|" || op == "^" || op == "<<" || op == ">>"; }
int rank(const Text &op) {
  static const std::map<Text, int> ranks{
      {"*", 10}, {"/", 10}, {"%", 10}, {"+", 9}, {"-", 9}, {"<<", 8}, {">>", 8}, {"<", 7}, {"<=", 7},
      {">", 7}, {">=", 7}, {"==", 6}, {"!=", 6}, {"&", 5}, {"^", 4}, {"|", 3}, {"&&", 2}, {"||", 1}};
  const auto it = ranks.find(op);
  return it == ranks.end() ? 0 : it->second;
}
bool isHex(uint64_t value) { return value > 9999; }
// The type C gives a number without a suffix, as this pass prints it.
Type plainType(uint64_t value) {
  if (value <= INT32_MAX) return intType;
  if (value <= UINT32_MAX) return {32, false}; // printed as hexadecimal
  return {64, value > INT64_MAX ? false : true};
}
Tree numberOf(uint64_t value, Type type) { return make({Node::number, type, "", {}, value, false}); }
Tree plainNumber(uint64_t value) { return make({Node::number, plainType(value), "", {}, value, true}); }
// Without a suffix, -2147483648 is a 64-bit number in C.
Tree signedNumber(int64_t value) {
  return make({Node::number, value >= 0 ? plainType(value) : value > INT32_MIN ? intType : Type{64, true}, "", {}, uint64_t(value), true});
}
bool nonNegative(const Tree &t) { return !t->type.sign || int64_t(t->value) >= 0; }

Tree binary(const Text &op, Tree a, Tree b) {
  Type type;
  if (compares(op) || op == "&&" || op == "||")
    type = intType;
  else if (op == "<<" || op == ">>")
    type = promoted(a->type);
  else
    type = common(a->type, b->type);
  return make({Node::binary, type, op, {std::move(a), std::move(b)}});
}

Text show(const Tree &t, int outer = 0);
Text wrap(const Text &s, bool parentheses) { return parentheses ? "(" + s + ")" : s; }
Text show(const Tree &t, int outer) {
  constexpr int tight = 12;
  switch (t->kind) {
  case Node::name:
  case Node::call:
    return t->text;
  case Node::number: {
    if (t->type.sign && int64_t(t->value) < 0)
      return wrap(std::to_string(int64_t(t->value)), outer >= tight);
    char hex[24];
    snprintf(hex, sizeof hex, "0x%llx", static_cast<unsigned long long>(t->value));
    const Text digits = isHex(t->value) ? Text(hex) : std::to_string(t->value);
    return digits + (t->plain ? "" : t->type.bits == 64 ? (t->type.sign ? "ll" : "ull") : t->type.sign ? "" : "u");
  }
  case Node::cast:
    return "(" + spell(t->type) + ")" + show(t->of[0], tight);
  case Node::load:
    return "*(" + spell(t->type) + " *)" + show(t->of[0], tight);
  case Node::unary:
    return t->text + show(t->of[0], tight);
  case Node::binary: {
    const int own = rank(t->text);
    Text out;
    for (int side = 0; side < 2; side++) {
      const Tree &k = t->of[side];
      bool inside = false;
      if (k->kind == Node::binary) {
        const int r = rank(k->text);
        inside = r < own || (side && r == own) ||
                 (compares(k->text) && compares(t->text)) ||
                 (k->text != t->text && (bitwise(k->text) || bitwise(t->text) || k->text == "&&"));
      } else
        inside = k->kind == Node::choice;
      out += (side ? " " + t->text + " " : "") + wrap(show(k), inside);
    }
    return wrap(out, outer > 0);
  }
  case Node::choice:
    return wrap(wrap(show(t->of[0]), t->of[0]->kind == Node::choice) + " ? " +
                    wrap(show(t->of[1]), t->of[1]->kind == Node::choice) + " : " + show(t->of[2]),
                outer > 0);
  }
  return "";
}

// Recursive descent over the C subset that best-effort lines use. Anything
// else fails, and the line is then shown exactly as it is.
struct Unreadable {};
class Parser {
  const Text &s;
  const std::map<Text, Type> &types;
  size_t at = 0;
  int depth = 0;
  static bool wordStart(char c) { return std::isalpha(static_cast<unsigned char>(c)) || c == '_'; }
  static bool word(char c) { return wordStart(c) || std::isdigit(static_cast<unsigned char>(c)); }
  void space() { while (at < s.size() && s[at] == ' ') at++; }
  bool take(const char *token) {
    space();
    const size_t n = std::strlen(token);
    if (s.compare(at, n, token)) return false;
    at += n;
    return true;
  }
  void need(const char *token) { if (!take(token)) throw Unreadable{}; }
  Text identifier() {
    space();
    const size_t from = at;
    if (at >= s.size() || !wordStart(s[at])) throw Unreadable{};
    while (at < s.size() && word(s[at])) at++;
    return s.substr(from, at - from);
  }
  Text operation() {
    space();
    static const char *known[] = {"<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "*", "/", "%", "+", "-", "<", ">", "&", "^", "|"};
    for (const char *op : known)
      if (!s.compare(at, std::strlen(op), op)) return op;
    return "";
  }
  Tree number() {
    const bool hex = s[at] == '0' && at + 1 < s.size() && s[at + 1] == 'x';
    const size_t from = at + (hex ? 2 : 0);
    const char *end = s.data() + s.size();
    uint64_t value = 0;
    const auto [p, error] = std::from_chars(s.data() + from, end, value, hex ? 16 : 10);
    if (error != std::errc{}) throw Unreadable{};
    at = p - s.data();
    const size_t start = at;
    while (at < s.size() && word(s[at])) at++;
    const Text suffix = s.substr(start, at - start);
    if (suffix == "ull") return numberOf(value, u64Type);
    if (suffix == "u" && value <= UINT32_MAX) return numberOf(value, {32, false});
    if (!suffix.empty() || value > INT64_MAX || (!hex && value > INT32_MAX && value <= UINT32_MAX)) throw Unreadable{};
    return plainNumber(value);
  }
  Tree unary() {
    if (++depth > 120) throw Unreadable{};
    struct Leave { int &d; ~Leave() { d--; } } leave{depth};
    space();
    if (at >= s.size()) throw Unreadable{};
    if (take("*")) {
      need("(");
      const auto type = named(identifier());
      if (!type || !take("*") || !take(")")) throw Unreadable{};
      return make({Node::load, *type, "", {unary()}});
    }
    if (s[at] == '!' && at + 1 < s.size() && s[at + 1] != '=') {
      at++;
      return make({Node::unary, intType, "!", {unary()}});
    }
    if (take("~")) {
      Tree t = unary();
      return make({Node::unary, promoted(t->type), "~", {t}});
    }
    if (take("(")) {
      const size_t back = at;
      space();
      if (at < s.size() && wordStart(s[at])) {
        const auto type = named(identifier());
        if (type) {
          need(")");
          return make({Node::cast, *type, "", {unary()}});
        }
      }
      at = back;
      Tree t = expression(1);
      need(")");
      return t;
    }
    if (std::isdigit(static_cast<unsigned char>(s[at]))) return number();
    const size_t from = at;
    const Text id = identifier();
    if (at < s.size() && s[at] == '(') {
      // An operation outside the model. Its arguments are never changed.
      if (!id.starts_with("__")) throw Unreadable{};
      int open = 0;
      do {
        if (at >= s.size() || s[at] == '"' || s[at] == ';') throw Unreadable{};
        open += s[at] == '(' ? 1 : s[at] == ')' ? -1 : 0;
        at++;
      } while (open);
      return make({Node::call, {}, s.substr(from, at - from)});
    }
    const auto type = types.find(id);
    if (type == types.end()) throw Unreadable{};
    return make({Node::name, type->second, id});
  }
  Tree expression(int least) {
    if (++depth > 120) throw Unreadable{};
    struct Leave { int &d; ~Leave() { d--; } } leave{depth};
    Tree left = unary();
    for (;;) {
      const Text op = operation();
      const int r = rank(op);
      if (op.empty() || r < least) break;
      at += op.size();
      left = binary(op, left, expression(r + 1));
    }
    if (least <= 1 && take("?")) {
      Tree yes = expression(1);
      need(":");
      Tree no = expression(1);
      const Type type = common(yes->type, no->type);
      left = make({Node::choice, type, "", {left, yes, no}});
    }
    return left;
  }

public:
  Parser(const Text &text, const std::map<Text, Type> &types) : s(text), types(types) {}
  Tree all() {
    Tree t = expression(1);
    space();
    if (at != s.size()) throw Unreadable{};
    return t;
  }
};

bool isNumber(const Tree &t, uint64_t value) { return t->kind == Node::number && t->value == value && nonNegative(t); }
bool isBinary(const Tree &t, const char *op) { return t->kind == Node::binary && t->text == op; }

Tree cast(Type to, Tree t) {
  if (!t->type.known())
    return make({Node::cast, to, "", {t}});
  if (t->kind == Node::number && to.bits <= 64) {
    const uint64_t kept = to.bits == 64 ? t->value : t->value & ((1ull << to.bits) - 1);
    if (!to.sign)
      return to.bits < 32 ? plainNumber(kept) : numberOf(kept, to);
    const int64_t value = to.bits == 64 ? int64_t(kept) : int64_t(kept << (64 - to.bits)) >> (64 - to.bits);
    // Only if the plain number has the type that the conversion gives.
    if (const Tree n = signedNumber(value); value != INT64_MIN && n->type == promoted(to))
      return n;
  }
  // Only the low bits are kept, so an inner cast that keeps as many is not needed.
  while (t->kind == Node::cast && t->type.bits >= to.bits && t->of[0]->type.known())
    t = t->of[0];
  if (t->type == to)
    return t;
  return make({Node::cast, to, "", {t}});
}

// A value converted to `to` by its place, as in an assignment or as an operand
// next to a value of that type. An equal explicit conversion is not needed.
Tree converted(Tree t, Type to) {
  while (t->kind == Node::cast && t->type == to && t->of[0]->type.known() && t->of[0]->type.bits <= to.bits)
    t = t->of[0];
  if (t->kind == Node::number && !t->plain && nonNegative(t))
    t = plainNumber(t->value);
  return t;
}

// Leaves out what the other operand's type already does.
void balance(Tree &a, Tree &b) {
  const Type type = common(a->type, b->type);
  if (!type.known())
    return;
  for (int pass = 0; pass < 2; pass++)
    for (auto [one, other] : {std::pair{&a, &b}, std::pair{&b, &a}}) {
      const Tree shorter = converted(*one, type);
      if (shorter != *one && common(shorter->type, (*other)->type) == type)
        *one = shorter;
    }
}

// x ^ SIGN, the form in which signed order is printed as unsigned order.
Tree flipped(const Tree &t, unsigned bits) {
  if (t->kind == Node::number) {
    const uint64_t value = t->value ^ (1ull << (bits - 1));
    // C has no plain form for the smallest 64-bit number.
    return value == 1ull << 63 ? nullptr : signedNumber(bits == 64 ? int64_t(value) : int32_t(value));
  }
  if (isBinary(t, "^") && t->type == Type{bits, false} && isNumber(t->of[1], 1ull << (bits - 1)))
    return cast({bits, true}, t->of[0]);
  return nullptr;
}

Tree simplify(const Tree &t);
Tree negated(const Tree &t) {
  if (t->kind == Node::unary && t->text == "!" && t->of[0]->kind == Node::binary &&
      (compares(t->of[0]->text) || t->of[0]->text == "&&" || t->of[0]->text == "||"))
    return t->of[0];
  static const std::map<Text, Text> opposite{{"==", "!="}, {"!=", "=="}, {"<", ">="}, {">=", "<"}, {">", "<="}, {"<=", ">"}};
  if (t->kind == Node::binary && compares(t->text) && t->of[0]->type.known() && t->of[1]->type.known())
    return binary(opposite.at(t->text), t->of[0], t->of[1]);
  return make({Node::unary, intType, "!", {t}});
}

Tree simplifyBinary(const Text &op, Tree a, Tree b) {
  if (op == "<" || op == "<=" || op == ">" || op == ">=") {
    const Type type = common(a->type, b->type);
    if (type.known() && !type.sign && type.bits <= 64 &&
        (a->kind != Node::number || b->kind != Node::number)) {
      Tree x = flipped(a, type.bits), y = flipped(b, type.bits);
      const Type wanted{type.bits, true};
      if (x && y && common(x->type, y->type) == wanted) {
        balance(x, y);
        return binary(op, x, y);
      }
    }
  }
  if (op == "-") {
    const Type type = common(a->type, b->type);
    if (type.known() && !type.sign && type.bits <= 64) {
      const uint64_t top = 1ull << (type.bits - 1);
      // ((x ^ SIGN) >> n) - (SIGN >> n) is an arithmetic shift.
      if (isBinary(a, ">>") && isBinary(b, ">>") && isBinary(a->of[0], "^") && a->type == type && b->type == type &&
          isNumber(a->of[0]->of[1], top) && isNumber(b->of[0], top) && a->of[1]->kind == Node::number &&
          isNumber(b->of[1], a->of[1]->value) && a->of[1]->value < type.bits)
        return cast({type.bits, false}, binary(">>", cast({type.bits, true}, a->of[0]->of[0]), a->of[1]));
      // ((x & 0xff) ^ 0x80) - 0x80 is a sign extension.
      if (isBinary(a, "^") && a->type == type && isBinary(a->of[0], "&") && a->of[0]->type == type)
        for (unsigned bits : {8u, 16u, 32u})
          if (bits < type.bits && isNumber(a->of[1], 1ull << (bits - 1)) && isNumber(b, 1ull << (bits - 1)) &&
              isNumber(a->of[0]->of[1], (1ull << bits) - 1))
            return make({Node::cast, type, "", {cast({bits, true}, a->of[0]->of[0])}});
    }
  }
  if (op == "<<" || op == ">>") {
    if (b->kind == Node::number && nonNegative(b))
      b = plainNumber(b->value);
  } else if (op != "&&" && op != "||")
    balance(a, b);
  return binary(op, a, b);
}

// The same value and the same type with fewer signs on the page.
Tree simplify(const Tree &t) {
  switch (t->kind) {
  case Node::number:
  case Node::name:
  case Node::call:
    return t;
  case Node::load:
    return make({Node::load, t->type, "", {converted(simplify(t->of[0]), u64Type)}});
  case Node::cast:
    return cast(t->type, simplify(t->of[0]));
  case Node::unary: {
    const Tree k = simplify(t->of[0]);
    if (t->text == "!") return negated(k);
    return make({Node::unary, promoted(k->type), t->text, {k}});
  }
  case Node::binary:
    return simplifyBinary(t->text, simplify(t->of[0]), simplify(t->of[1]));
  case Node::choice: {
    Tree yes = simplify(t->of[1]), no = simplify(t->of[2]);
    balance(yes, no);
    return make({Node::choice, common(yes->type, no->type), "", {simplify(t->of[0]), yes, no}});
  }
  }
  return t;
}

// The right side of an assignment to a place of a known type.
Tree stored(Tree t, Type place, bool memory) {
  if (!place.known())
    return t;
  // A store writes the low bits, and its address already names their number.
  if (memory)
    while (t->kind == Node::cast && t->type.bits >= place.bits && t->of[0]->type.known())
      t = t->of[0];
  return converted(t, place);
}

struct Line {
  size_t source;               // index in the best-effort body
  Text indent, before, after;  // text around the condition or value
  Tree value;                  // null when the line is shown as it is
  Text whole, comment;
  Text label, target;          // block names
  bool jump = false, branch = false, shown = true;
  std::vector<size_t> from;
};

bool isBlock(const Text &s) {
  return s.starts_with("block_") && s.size() > 6 &&
         std::all_of(s.begin() + 6, s.end(), [](unsigned char c) { return std::isdigit(c); });
}

Line read(size_t index, Text text, const std::map<Text, Type> &types) {
  Line line{index};
  line.whole = text;
  line.from = {index};
  const size_t first = text.find_first_not_of(' ');
  if (first == Text::npos)
    return line;
  line.indent = text.substr(0, first);
  text = text.substr(first);
  // A comment at the end stays as it is. One inside the code is a mark on an
  // inferred argument, and such a line does not parse below.
  if (const size_t open = text.find("/*"); open != Text::npos) {
    if (text.find("*/", open) != text.size() - 2)
      return line;
    line.comment = text.substr(open);
    text = text.substr(0, open);
    while (text.ends_with(" ")) text.pop_back();
  }
  if (text.ends_with(":") && isBlock(text.substr(0, text.size() - 1))) {
    line.label = text.substr(0, text.size() - 1);
    return line;
  }
  const auto target = [](const Text &s) { // goto block_N;
    const Text name = s.starts_with("goto ") && s.ends_with(";") ? s.substr(5, s.size() - 6) : "";
    return isBlock(name) ? name : "";
  };
  if (line.target = target(text); !line.target.empty()) {
    line.jump = true;
    return line;
  }
  try {
    const auto parse = [&](const Text &s) { return simplify(Parser(s, types).all()); };
    if (text.starts_with("if (") || text.starts_with("} while (")) {
      const size_t from = text.find('(') + 1;
      size_t to = from;
      for (int open = 1; open;) {
        if (to >= text.size() || text[to] == '"') return line;
        open += text[to] == '(' ? 1 : text[to] == ')' ? -1 : 0;
        to++;
      }
      const Text rest = text.substr(to);
      const Text destination = rest.starts_with(" ") ? target(rest.substr(1)) : "";
      if (text[0] == 'i' ? destination.empty() && rest != " {" && rest != " break;" && rest != " raise_divide_error();"
                         : rest != ";")
        return line;
      line.value = parse(text.substr(from, to - 1 - from));
      line.before = text.substr(0, from);
      line.after = ")" + rest;
      line.target = destination;
      line.branch = !destination.empty();
      return line;
    }
    if (!text.ends_with(";"))
      return line;
    text.pop_back();
    if (text.starts_with("return ")) {
      line.value = stored(parse(text.substr(7)), u64Type, false);
      line.before = "return ";
      line.after = ";";
      return line;
    }
    const size_t equal = text.find(" = ");
    if (equal == Text::npos)
      return line;
    const Text left = text.substr(0, equal);
    const Tree place = parse(left);
    if (place->kind != Node::name && place->kind != Node::load)
      return line;
    line.value = stored(parse(text.substr(equal + 3)), place->type, place->kind == Node::load);
    line.before = show(place) + " = ";
    line.after = ";";
  } catch (const Unreadable &) {
    line.value = nullptr;
  }
  return line;
}

// The line that execution reaches after `i` without a jump, if it is the start
// of `target`. Labels on the way do nothing.
bool continuesAt(const std::vector<Line> &lines, size_t i, const Text &target) {
  for (i++; i < lines.size(); i++) {
    if (!lines[i].shown) continue;
    if (lines[i].label.empty()) return false;
    if (lines[i].label == target) return true;
  }
  return false;
}

unsigned weakness(NSString *confidence) {
  return [confidence isEqual:@"modeled"] ? 0 : [confidence isEqual:@"inferred"] ? 1 : 2;
}
NSString *utf8(const Text &s) {
  NSString *out = [[NSString alloc] initWithBytes:s.data() length:s.size() encoding:NSUTF8StringEncoding];
  require(out != nil, "readable text is not valid UTF-8");
  return out;
}
} // namespace

NSDictionary *view(NSDictionary *body) {
  NSArray<NSDictionary *> *rows = body[@"lines"];
  if (![body[@"status"] isEqual:@"available"] || !rows)
    return @{@"status" : @"unavailable", @"reason" : @"This function has no best-effort lines to shorten."};
  std::map<Text, Type> types;
  for (NSDictionary *row in rows) {
    if (![row[@"ir"] isEqual:@"variable"]) continue;
    const Text text = [row[@"text"] UTF8String];
    const size_t gap = text.find(' '), end = text.find_first_of(" ;", gap == Text::npos ? gap : gap + 1);
    if (gap != Text::npos && end != Text::npos)
      types[text.substr(gap + 1, end - gap - 1)] = named(text.substr(0, gap)).value_or(Type{});
  }
  std::vector<Line> lines;
  for (NSUInteger i = 0; i < rows.count; i++) {
    const Text text = [rows[i][@"text"] UTF8String];
    if ([rows[i][@"ir"] isEqual:@"variable"])
      lines.push_back({.source = i, .whole = text, .from = {i}});
    else
      lines.push_back(read(i, text, types));
  }
  NSMutableArray *hidden = NSMutableArray.array;
  const auto modeled = [&](const Line &line) { return weakness(rows[line.source][@"confidence"]) == 0; };
  const auto hide = [&](Line &line, NSString *reason) {
    line.shown = false;
    [hidden addObject:@{@"line" : @(line.source), @"reason" : reason}];
  };
  for (size_t i = 0; i < lines.size(); i++) {
    Line &line = lines[i];
    if (!line.shown) continue;
    if (line.jump && line.comment.empty() && modeled(line) && continuesAt(lines, i, line.target))
      hide(line, @"The next line is where this jump goes.");
    // if (c) goto A; goto B; A:   becomes   if (!c) goto B; A:
    if (line.branch && line.comment.empty() && i + 1 < lines.size() && lines[i + 1].shown && lines[i + 1].jump &&
        lines[i + 1].comment.empty() && lines[i + 1].indent == line.indent && continuesAt(lines, i + 1, line.target)) {
      line.value = negated(line.value);
      line.target = lines[i + 1].target;
      line.after = ") goto " + line.target + ";";
      line.from.push_back(lines[i + 1].source);
      lines[i + 1].shown = false;
    }
  }
  std::set<Text> targets;
  for (const auto &line : lines)
    if (line.shown) targets.insert(line.target);
  for (auto &line : lines)
    if (line.shown && !line.label.empty() && line.comment.empty() && modeled(line) && !targets.contains(line.label))
      hide(line, @"No jump goes to this label.");
  NSMutableArray *out = NSMutableArray.array;
  for (const auto &line : lines) {
    if (!line.shown) continue;
    const Text text = line.value ? line.indent + line.before + show(line.value) + line.after +
                                       (line.comment.empty() ? "" : " " + line.comment)
                                 : line.whole;
    NSMutableArray *from = NSMutableArray.array, *reasons = NSMutableArray.array;
    NSString *confidence = @"modeled";
    for (const size_t source : line.from) {
      NSDictionary *row = rows[source];
      [from addObject:@(source)];
      if (weakness(row[@"confidence"]) > weakness(confidence)) confidence = row[@"confidence"];
      if (row[@"why"] && ![reasons containsObject:row[@"why"]]) [reasons addObject:row[@"why"]];
    }
    NSMutableDictionary *shown = [@{@"text" : utf8(text), @"address" : rows[line.source][@"address"],
                                    @"confidence" : confidence, @"from" : from} mutableCopy];
    if (reasons.count) shown[@"why"] = [reasons componentsJoinedByString:@" "];
    [out addObject:shown];
  }
  [hidden sortUsingDescriptors:@[ [NSSortDescriptor sortDescriptorWithKey:@"line" ascending:YES] ]];
  return @{@"status" : @"available", @"lines" : out, @"hidden" : hidden};
}
} // namespace ghost::readable

extern "C" char *ghost_readable_function(const char *document) {
  @autoreleasepool {
    NSData *bytes = document ? [NSData dataWithBytes:document length:strlen(document)] : nil;
    NSMutableDictionary *report = bytes ? [NSJSONSerialization JSONObjectWithData:bytes options:NSJSONReadingMutableContainers error:nil] : nil;
    if (![report isKindOfClass:NSMutableDictionary.class] || ![report[@"bestEffort"] isKindOfClass:NSMutableDictionary.class])
      return document ? strdup(document) : nullptr;
    try {
      report[@"bestEffort"][@"readable"] = ghost::readable::view(report[@"bestEffort"]);
    } catch (const std::exception &e) {
      report[@"bestEffort"][@"readable"] = @{@"status" : @"unavailable", @"reason" : @(e.what())};
    }
    return ghost::SnapshotJSON::encode(report);
  }
}
