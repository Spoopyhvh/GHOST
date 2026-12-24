#include "Readable.hpp"
#include "SnapshotJSON.hpp"
#include "GhostCore.h"
#include <algorithm>
#include <bitset>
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
  Text alias;          // the name of the stack slot that a load reads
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
    if (!t->alias.empty())
      return t->alias;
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
  if (op == "+" || op == "-") {
    // (x - 168) + 40 is x - 128. Unsigned arithmetic wraps, so this is exact.
    const Type type = common(a->type, b->type);
    if (type.known() && !type.sign && type.bits <= 64 && b->kind == Node::number && nonNegative(b) &&
        (isBinary(a, "+") || isBinary(a, "-")) && a->type == type && a->of[1]->kind == Node::number && nonNegative(a->of[1])) {
      const uint64_t mask = type.bits == 64 ? ~0ull : (1ull << type.bits) - 1;
      const uint64_t sum = ((a->text == "+" ? a->of[1]->value : -a->of[1]->value) + (op == "+" ? b->value : -b->value)) & mask;
      const bool down = sum >> (type.bits - 1);
      const Tree x = a->of[0];
      if (!sum) return x->type == type ? x : cast(type, x);
      return simplifyBinary(down ? "-" : "+", x, numberOf(down ? -sum & mask : sum, type));
    }
  }
  if (op == "<<" || op == ">>") {
    if (b->kind == Node::number && nonNegative(b))
      b = plainNumber(b->value);
    if (isNumber(b, 0) && a->type.known() && a->type.bits >= 32) return a;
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
    return make({Node::load, t->type, "", {converted(simplify(t->of[0]), u64Type)}, 0, false, t->alias});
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

// One argument of a call, with the mark that says how sure the engine is.
struct Argument {
  Tree value;
  Text mark;
};
struct Line {
  size_t source;               // index in the best-effort body
  Text indent, before, after;  // text around the condition or value
  Tree value;                  // null when the line is shown as it is
  Text whole, comment;
  Text label, target;          // block names
  bool jump = false, branch = false, shown = true;
  std::vector<size_t> from;    // the line's own source first
  Tree place;                  // the left side of an assignment
  bool call = false;
  Text results, callee;        // of a call: "x0 = " and the name shown
  std::vector<Argument> arguments;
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
      line.target = destination;
      line.branch = !destination.empty();
      line.value = parse(text.substr(from, to - 1 - from));
      line.before = text.substr(0, from);
      line.after = ")" + rest;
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
    line.place = place;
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

Text written(const Line &line) {
  if (line.call) {
    Text out = line.indent + line.results + line.callee + "(";
    for (size_t k = 0; k < line.arguments.size(); k++)
      out += (k ? ", " : "") + show(line.arguments[k].value) + " " + line.arguments[k].mark;
    return out + "); " + line.comment;
  }
  if (!line.value)
    return line.whole;
  return line.indent + line.before + (line.place ? show(line.place) + " = " : "") + show(line.value) + line.after +
         (line.comment.empty() ? "" : " " + line.comment);
}

Text withoutComments(Text s) {
  for (size_t open; (open = s.find("/*")) != Text::npos;) {
    const size_t close = s.find("*/", open);
    s.erase(open, close == Text::npos ? close : close + 2 - open);
  }
  while (s.ends_with(" ")) s.pop_back();
  const size_t first = s.find_first_not_of(' ');
  return first == Text::npos ? "" : s.substr(first);
}
bool isWord(char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; }
template <class F> void eachWord(const Text &s, F f) {
  for (size_t i = 0; i < s.size();) {
    size_t j = i;
    while (j < s.size() && isWord(s[j])) j++;
    if (j > i) f(s.substr(i, j - i));
    i = j > i ? j : i + 1;
  }
}

// An argument fills a whole register. A place in an argument list does not say
// so, and a signed value therefore keeps its conversion.
Tree argument(const Tree &t) {
  const Tree shorter = converted(t, u64Type);
  return shorter->type.sign && !(shorter->kind == Node::number && nonNegative(shorter)) ? t : shorter;
}

// What the engine says about a call, without the parts that are the same for
// every call. The whole text is on the original line.
Text shortComment(const Text &comment, bool named) {
  Text out = named ? "" : comment.substr(3, comment.find("; ") - 3) + "; ", rest = comment.substr(3, comment.size() - 6);
  bool unknown = true, imported = false;
  Text notes;
  while (!rest.empty()) {
    const size_t end = rest.find("; ");
    const Text part = rest.substr(0, end);
    rest = end == Text::npos ? "" : rest.substr(end + 2);
    if (part.starts_with("imported ")) imported = true;
    if (part.starts_with("does not return")) unknown = false;
    if (part.starts_with("does not return") || part.starts_with("possible further arguments") ||
        part.starts_with("stack arguments") || part.starts_with("calling convention unknown"))
      notes += "; " + part;
  }
  out += imported ? "imported" : "";
  if (unknown) out += out.empty() || out.ends_with("; ") ? "effects unknown" : ", effects unknown";
  return "/* " + out + notes + " */";
}

// A call whose arguments can all be read becomes a list of values. A direct
// call shows the name of its import, or its address in the form in which GHOST
// names a function without a symbol.
void readCall(Line &line, NSDictionary *row, const std::map<Text, Type> &types) {
  const Text code = line.whole.substr(line.indent.size());
  const size_t start = code.starts_with("(") ? code.find(") = __call") : code.find("__call");
  if (![row[@"call"] isKindOfClass:NSDictionary.class] || start == Text::npos || code.starts_with("return "))
    return;
  const size_t name = code.find("__call", start);
  size_t at = code.find('(', name);
  if (at == Text::npos) return;
  Text callee = code.substr(name, at - name);
  const auto closing = [&](size_t open) { // position after the matching parenthesis
    int depth = 0;
    for (size_t i = open; i < code.size(); i++) {
      if (!code.compare(i, 2, "/*")) { i = code.find("*/", i); if (i == Text::npos) return i; i++; continue; }
      if (code[i] == '(') depth++;
      if (code[i] == ')' && !--depth) return i + 1;
    }
    return Text::npos;
  };
  if (callee == "__call_indirect") {
    const size_t end = closing(at);
    if (end == Text::npos || end >= code.size() || code[end] != '(') return;
    callee = code.substr(name, end - name);
    at = end;
  } else if (callee != "__call")
    return;
  const size_t end = closing(at);
  if (end == Text::npos || code.compare(end, 4, "; /*") || !code.ends_with(" */")) return;
  std::vector<Argument> arguments;
  for (size_t i = at + 1; i < end - 1;) {
    const size_t mark = code.find(" /* ", i), stop = mark == Text::npos ? mark : code.find(" */", mark);
    if (stop == Text::npos || stop >= end) return;
    try {
      arguments.push_back({simplify(Parser(code.substr(i, mark - i), types).all()), code.substr(mark + 1, stop + 2 - mark)});
    } catch (const Unreadable &) { return; }
    i = stop + 3;
    if (i < end - 1) {
      if (code.compare(i, 2, ", ")) return;
      i += 2;
    }
  }
  const Text comment = code.substr(end + 2);
  bool direct = false;
  if (callee == "__call") {
    NSString *import = row[@"call"][@"import"];
    if ([import isKindOfClass:NSString.class] && import.length) {
      Text symbol = import.UTF8String;
      if (symbol.starts_with("_")) symbol = symbol.substr(1);
      if (!symbol.empty() && !std::isdigit(static_cast<unsigned char>(symbol[0])) && std::all_of(symbol.begin(), symbol.end(), isWord) &&
          !types.contains(symbol))
        callee = symbol, direct = true;
    } else
      for (const char *start : {"/* bl #0x", "/* call 0x"})
        if (comment.starts_with(start)) {
          const size_t from = std::strlen(start), to = comment.find(';');
          const Text digits = comment.substr(from, to == Text::npos ? to : to - from);
          if (!digits.empty() && std::all_of(digits.begin(), digits.end(), [](unsigned char c) { return std::isxdigit(c); }))
            callee = "sub_" + digits, direct = true;
        }
  }
  line.call = true;
  line.results = code.substr(0, name);
  line.callee = callee;
  line.arguments = std::move(arguments);
  line.comment = shortComment(comment, direct);
}

template <class F> void eachNode(const Tree &t, const F &f) {
  for (const auto &k : t->of) eachNode(k, f);
  f(t);
}
bool touches(const Tree &t) { // a load, or an operation outside the model
  bool found = false;
  eachNode(t, [&](const Tree &n) { found |= n->kind == Node::load || n->kind == Node::call; });
  return found;
}

// Moves values to where they are read. Everything here works on the control
// flow of the printed lines. A line that the pass cannot read, or whose kind
// it does not know, may read and change every variable and all memory.
class Values {
  static constexpr size_t limit = 192;
  using Names = std::bitset<limit>;
  struct Effect {
    Names reads, writes;
    bool memory = false; // loads, stores, calls and operations outside the model
    bool ends = false;   // nothing follows
  };
  std::vector<Line> &lines;
  NSArray<NSDictionary *> *rows;
  const std::map<Text, Type> &types;
  std::map<Text, size_t> index;
  std::vector<Text> names;
  std::vector<Effect> effects;
  std::vector<std::vector<size_t>> next, before;
  std::vector<bool> anywhere; // may be reached by a jump that the text does not show
  Names unusable;
  size_t first = 0;
  std::map<Text, NSDictionary *> aliases;

  Text ir(size_t i) const { return [rows[lines[i].source][@"ir"] UTF8String]; }
  unsigned weak(size_t i) const {
    NSString *c = rows[lines[i].source][@"confidence"];
    return [c isEqual:@"modeled"] ? 0 : [c isEqual:@"inferred"] ? 1 : 2;
  }
  void mention(Names &set, const Text &text) const {
    eachWord(text, [&](const Text &w) { if (const auto it = index.find(w); it != index.end()) set.set(it->second); });
  }
  void collect(Names &set, const Tree &t) const { mention(set, show(t)); }
  static bool known(const Text &ir) {
    static const std::set<Text> exact{"unknown.intrinsic", "unknown.flags", "variable", "label", "jump", "branch", "loop", "unreached"};
    return exact.contains(ir);
  }

  Effect effectOf(size_t i) const {
    const Line &line = lines[i];
    Effect e;
    const Text kind = ir(i);
    if (!line.shown || kind == "unreached" || !line.label.empty() || line.jump)
      return e;
    if (kind == "variable") {
      e.writes.set(index.at(variable(line.whole)));
      return e;
    }
    const Text code = withoutComments(line.whole);
    if (kind.starts_with("unknown.call") && !code.starts_with("return ")) {
      e.memory = true;
      e.writes.set();
      NSDictionary *call = rows[line.source][@"call"];
      if ([call isKindOfClass:NSDictionary.class] && [call[@"kept"] isKindOfClass:NSArray.class])
        for (NSString *name in call[@"kept"])
          if (const auto it = index.find(name.UTF8String); it != index.end()) e.writes.reset(it->second);
      if (line.call) {
        for (const auto &a : line.arguments) collect(e.reads, a.value);
        mention(e.reads, line.callee);
      } else
        mention(e.reads, code);
      e.ends = [call[@"returns"] isKindOfClass:NSString.class] && [call[@"returns"] hasPrefix:@"never"];
      return e;
    }
    if (line.value) {
      e.memory = touches(line.value) || (line.place && line.place->kind == Node::load) ||
                 line.after.find("raise_") != Text::npos;
      collect(e.reads, line.value);
      if (line.place && line.place->kind == Node::name)
        e.writes.set(index.at(line.place->text));
      else if (line.place && line.place->alias.empty())
        collect(e.reads, line.place->of[0]);
      e.ends = line.before == "return ";
      return e;
    }
    if (code.empty() || code == "}" || code == "} else {" || code == "do {" || code == "while (1) {")
      return e;
    e.memory = true;
    if (kind == "unknown.intrinsic" || kind == "unknown.flags") {
      const size_t equal = code.find(" = ");
      mention(e.reads, equal == Text::npos ? code : code.substr(equal + 3));
      if (equal != Text::npos) mention(e.writes, code.substr(0, equal));
      return e;
    }
    e.reads.set();
    e.writes.set();
    e.ends = kind.starts_with("leave.") || kind == "unresolved" || code.starts_with("return");
    return e;
  }

public:
  static Text variable(const Text &text) { // "uint64_t x0 = in_x0;" gives x0
    const size_t gap = text.find(' '), end = text.find_first_of(" ;", gap == Text::npos ? gap : gap + 1);
    return gap == Text::npos || end == Text::npos ? "" : text.substr(gap + 1, end - gap - 1);
  }

private:
  // Edges between the printed lines. False when the nesting is not understood.
  bool connect(bool display = false) {
    const size_t n = lines.size();
    next.assign(n, {}), before.assign(n, {}), anywhere.assign(n, false);
    std::map<Text, size_t> labels;
    bool hiddenJumps = false;
    for (size_t i = 0; i < n; i++) {
      if (!lines[i].label.empty()) labels[lines[i].label] = i;
      hiddenJumps |= ir(i) == "leave.jump" || rows[lines[i].source][@"switch"] != nil;
    }
    struct Open { size_t head; bool loop; std::vector<size_t> breaks; };
    std::vector<Open> open;
    const auto edge = [&](size_t a, size_t b) { if (b < n) next[a].push_back(b), before[b].push_back(a); };
    for (size_t i = 0; i < n; i++) {
      const Line &line = lines[i];
      const Text code = withoutComments(line.whole), kind = ir(i);
      if (kind == "variable" || kind == "unreached" || code.empty()) { edge(i, i + 1); continue; }
      if (code == "do {" || code == "while (1) {") {
        open.push_back({i, true, {}});
        edge(i, i + 1);
      } else if (code.starts_with("if (") && code.ends_with(" {")) {
        open.push_back({i, false, {}});
        edge(i, i + 1);
      } else if (code == "} else {") {
        if (open.empty() || open.back().loop) return false;
        edge(open.back().head, i + 1);
        open.back() = {i, false, {}};
        // The end of the first part continues after the second one.
      } else if (code == "}" || (code.starts_with("} while (") && code.ends_with(");"))) {
        if (open.empty()) return false;
        const Open top = open.back();
        open.pop_back();
        const bool last = code != "}", endless = lines[top.head].whole.find("while (1) {") != Text::npos;
        if (top.loop != (last || endless)) return false;
        if (top.loop) edge(i, top.head);
        else edge(top.head, i); // no else part, or the end of the first part
        if (!top.loop || last) edge(i, i + 1);
        for (const size_t b : top.breaks) edge(b, i + 1);
      } else if (code.ends_with(" break;")) {
        auto loop = std::find_if(open.rbegin(), open.rend(), [](const Open &o) { return o.loop; });
        if (loop == open.rend()) return false;
        loop->breaks.push_back(i);
        edge(i, i + 1);
      } else if (code.find('{') != Text::npos || code.find('}') != Text::npos) {
        return false;
      } else {
        if (!line.target.empty()) {
          const auto to = labels.find(line.target);
          if (to == labels.end()) return false;
          edge(i, to->second);
        } else if (code.find("goto ") != Text::npos)
          return false;
        if (!line.jump && !(display ? code.starts_with("return ") || code == "return;" : effectOf(i).ends)) edge(i, i + 1);
      }
    }
    if (!open.empty()) return false;
    // Nothing falls from the end of a first part into the second one.
    while (first < n && ir(first) == "variable") first++;
    for (size_t i = first + 1; i < n; i++)
      anywhere[i] = before[i].empty() || (hiddenJumps && !lines[i].label.empty());
    return true;
  }

  // Lines that may run after `from` and before `v` changes. Their readers.
  void readers(size_t from, size_t v, std::vector<size_t> &out) const {
    std::vector<bool> seen(lines.size());
    std::vector<size_t> work = next[from];
    while (!work.empty()) {
      const size_t i = work.back();
      work.pop_back();
      if (seen[i]) continue;
      seen[i] = true;
      if (effects[i].reads[v]) out.push_back(i);
      if (!effects[i].writes[v]) work.insert(work.end(), next[i].begin(), next[i].end());
    }
    std::sort(out.begin(), out.end());
  }
  // The lines that may have set `v` when `at` starts, and the lines in between.
  // False when that is not known.
  bool setters(size_t at, size_t v, std::set<size_t> &out, std::vector<size_t> &between) const {
    std::vector<bool> seen(lines.size());
    if (anywhere[at] || at == 0) return false;
    std::vector<size_t> work = before[at];
    while (!work.empty()) {
      const size_t i = work.back();
      work.pop_back();
      if (seen[i]) continue;
      seen[i] = true;
      if (effects[i].writes[v]) { out.insert(i); continue; }
      between.push_back(i);
      if (anywhere[i] || i == 0) return false;
      work.insert(work.end(), before[i].begin(), before[i].end());
    }
    return true;
  }
  // Whether `to` follows `from` with no other way in or out on the way.
  bool straight(size_t from, size_t to) const {
    for (size_t i = from; i != to;) {
      if (next[i].size() != 1) return false;
      i = next[i][0];
      if (before[i].size() != 1 || anywhere[i]) return false;
    }
    return true;
  }

  static Tree replaced(const Tree &t, const Text &name, const Tree &with) {
    if (t->kind == Node::name) return t->text == name ? with : t;
    if (t->of.empty() || (t->kind == Node::load && !t->alias.empty())) return t;
    Node copy = *t;
    for (auto &k : copy.of) k = replaced(k, name, with);
    return make(std::move(copy));
  }
  // How `name` occurs in `t`, in the order in which C evaluates it left to right.
  struct Use {
    int count = 0;
    bool late = false;      // a load or call comes before it
    bool sometimes = false; // only one side of ?:, && or ||
    bool closed = false;    // inside an operation outside the model
  };
  void look(const Tree &t, const Text &name, Use &use, bool &event, bool optional = false) const {
    if (t->kind == Node::name && t->text == name)
      use.count++, use.late |= event, use.sometimes |= optional;
    if (t->kind == Node::call) {
      eachWord(t->text, [&](const Text &w) { use.closed |= w == name; });
      event = true;
    }
    if (t->kind == Node::load && !t->alias.empty()) { event = true; return; }
    for (size_t k = 0; k < t->of.size(); k++)
      look(t->of[k], name, use, event, optional || (k && (t->kind == Node::choice || t->text == "&&" || t->text == "||")));
    if (t->kind == Node::load) event = true;
  }

  // Replaces every read of one assigned name by the value, and leaves out the
  // assignment. False when one of the conditions does not hold.
  bool fold(size_t d) {
    Line &def = lines[d];
    if (!def.shown || !def.value || !def.place || def.place->kind != Node::name) return false;
    const Text name = def.place->text;
    const Type type = types.at(name);
    const size_t v = index.at(name);
    if (!type.known() || !def.value->type.known() || unusable[v]) return false;
    std::vector<size_t> uses;
    readers(d, v, uses);
    if (uses.empty()) return false;
    const Tree value = cast(type, def.value);
    const Tree bare = def.value->kind == Node::cast ? def.value->of[0] : def.value;
    const bool cheap = bare->kind == Node::name || bare->kind == Node::number, event = touches(def.value);
    // x0 = x0 + 1 can move too: without it, x0 still has the value that it reads.
    if (!cheap && uses.size() > 1) return false;
    struct Change { Tree value, place; std::vector<Tree> arguments; };
    std::vector<Change> changes;
    for (const size_t u : uses) {
      const Line &line = lines[u];
      if (u == d || (!line.value && !line.call)) return false;
      std::set<size_t> from;
      std::vector<size_t> between;
      if (!setters(u, v, from, between) || from != std::set<size_t>{d}) return false;
      for (const size_t i : between)
        if ((effects[i].writes & effects[d].reads).any() || (event && effects[i].memory)) return false;
      if (!cheap && !straight(d, u)) return false;
      Use use;
      bool seen = false;
      if (line.call) {
        eachWord(line.callee, [&](const Text &w) { use.closed |= w == name; });
        for (const auto &a : line.arguments) look(a.value, name, use, seen);
      } else {
        look(line.value, name, use, seen);
        if (line.place && line.place->kind == Node::load && line.place->alias.empty())
          look(line.place->of[0], name, use, seen);
      }
      if (!use.count || use.closed || (!cheap && use.count > 1) || (event && (use.late || use.sometimes))) return false;
      Change c;
      if (line.call)
        for (const auto &a : line.arguments) c.arguments.push_back(argument(simplify(replaced(a.value, name, value))));
      else {
        c.value = simplify(replaced(line.value, name, value));
        c.place = line.place;
        if (line.place && line.place->kind == Node::load) {
          c.place = simplify(replaced(line.place, name, value));
          c.value = stored(c.value, line.place->type, true);
        } else if (line.place)
          c.value = stored(c.value, line.place->type, false);
        else if (line.before == "return ")
          c.value = stored(c.value, u64Type, false);
      }
      Line trial = line;
      apply(trial, c);
      // A long line is harder to read than two short ones.
      if (!cheap && withoutComments(written(trial)).size() > 100) return false;
      changes.push_back(std::move(c));
    }
    for (size_t k = 0; k < uses.size(); k++) {
      Line &line = lines[uses[k]];
      apply(line, changes[k]);
      for (const size_t source : def.from)
        if (std::find(line.from.begin(), line.from.end(), source) == line.from.end()) line.from.push_back(source);
      effects[uses[k]] = effectOf(uses[k]);
    }
    def.shown = false;
    effects[d] = {};
    return true;
  }
  template <class C> static void apply(Line &line, const C &c) {
    if (line.call)
      for (size_t k = 0; k < c.arguments.size(); k++) line.arguments[k].value = c.arguments[k];
    else
      line.value = c.value, line.place = c.place;
  }

  // Names for stack slots. The engine gives the place of each access relative
  // to the stack pointer at entry, so a name stands for one fixed address. A
  // slot that is also accessed with another size or start keeps its address.
  void nameSlots() {
    struct Slot { long long at; unsigned bytes; };
    std::vector<std::optional<Slot>> slots(lines.size());
    std::map<long long, std::set<unsigned>> all;
    for (size_t i = 0; i < lines.size(); i++) {
      NSDictionary *stack = rows[lines[i].source][@"stack"];
      if (![stack isKindOfClass:NSDictionary.class]) continue;
      slots[i] = Slot{[stack[@"slot"] longLongValue], [stack[@"bytes"] unsignedIntValue]};
      all[slots[i]->at].insert(slots[i]->bytes);
    }
    const auto alone = [&](const Slot &s) {
      for (const auto &[at, sizes] : all)
        for (const unsigned bytes : sizes)
          if ((at != s.at || bytes != s.bytes) && at < s.at + (long long)s.bytes && s.at < at + (long long)bytes) return false;
      return true;
    };
    const Text pointer = index.contains("rsp") ? "rsp" : "sp";
    for (size_t i = 0; i < lines.size(); i++) {
      Line &line = lines[i];
      if (!slots[i] || !line.value || !alone(*slots[i])) continue;
      int loads = 0;
      Type type;
      const auto count = [&](const Tree &n) { if (n->kind == Node::load) loads++, type = n->type; };
      eachNode(line.value, count);
      if (line.place) eachNode(line.place, count);
      if (loads != 1 || type.bits != 8 * slots[i]->bytes) continue;
      const long long at = slots[i]->at;
      char name[40], address[80];
      snprintf(name, sizeof name, at < 0 ? "var_%llx" : "caller_%llx", at < 0 ? -at : at);
      Text shown = name;
      // A slot read both with and without a sign gets a name for each.
      if (type.sign) shown += "_signed";
      if (types.contains(shown)) continue;
      snprintf(address, sizeof address, at ? "(in_%s %c %lld)" : "in_%s", pointer.c_str(), at < 0 ? '-' : '+', at < 0 ? -at : at);
      const auto rename = [&](const auto &self, const Tree &t) -> Tree {
        Node copy = *t;
        if (t->kind == Node::load) copy.alias = shown;
        else for (auto &k : copy.of) k = self(self, k);
        return make(std::move(copy));
      };
      line.value = rename(rename, line.value);
      if (line.place) line.place = rename(rename, line.place);
      aliases[shown] = @{@"shown" : @(shown.c_str()), @"type" : @(spell(type).c_str()),
                         @"original" : @(("*(" + spell(type) + " *)" + address).c_str())};
    }
  }

  // A register that is stored at entry and loaded again only to give it back.
  template <class Hide> void foldSaves(const Hide &hide) {
    for (size_t s = 0; s < lines.size(); s++) {
      const Line &store = lines[s];
      if (!store.shown || !store.place || store.place->alias.empty() || !store.value ||
          store.value->kind != Node::name || weak(s) == 2) continue;
      const Text name = store.value->text;
      const size_t v = index.at(name);
      std::set<size_t> from;
      std::vector<size_t> between;
      if (unusable[v] || !setters(s, v, from, between) || from.size() != 1 || ir(*from.begin()) != "variable" ||
          !lines[*from.begin()].whole.ends_with(" = in_" + name + ";")) continue;
      std::vector<size_t> loads;
      bool good = true;
      for (size_t i = 0; good && i < lines.size(); i++) {
        if (i == s || !lines[i].shown || !lines[i].value) continue;
        bool here = lines[i].place && lines[i].place->alias == store.place->alias, whole = false;
        if (here) { good = false; break; }
        eachNode(lines[i].value, [&](const Tree &n) { here |= n->alias == store.place->alias; });
        if (!here) continue;
        whole = lines[i].value->kind == Node::load && lines[i].place && lines[i].place->kind == Node::name && lines[i].place->text == name;
        NSDictionary *stack = rows[lines[i].source][@"stack"];
        std::vector<size_t> used;
        if (whole) readers(i, v, used);
        for (const size_t u : used) whole &= ir(u) == "leave.jump";
        good = whole && weak(i) != 2 && [stack[@"value"] isEqual:@(("in_" + name).c_str())];
        loads.push_back(i);
      }
      if (!good || loads.empty()) continue;
      hide(lines[s], [NSString stringWithFormat:@"Saves %s for the caller.", name.c_str()]);
      effects[s] = {};
      for (const size_t i : loads) {
        hide(lines[i], [NSString stringWithFormat:@"Gives %s back to the caller.", name.c_str()]);
        effects[i] = {};
      }
    }
  }

  // Whether a line can go together with the lines that moved into it: none is
  // unverified, and none is also part of another line.
  bool removable(size_t i) const {
    for (const size_t source : lines[i].from) {
      if ([rows[source][@"confidence"] isEqual:@"unverified"]) return false;
      for (size_t k = 0; lines[i].from.size() > 1 && k < lines.size(); k++)
        if (k != i && lines[k].shown && std::find(lines[k].from.begin(), lines[k].from.end(), source) != lines[k].from.end()) return false;
    }
    return true;
  }

  // Changes of the stack or frame pointer that no shown line reads.
  template <class Hide> void foldPointers(const Hide &hide) {
    std::set<size_t> moves;
    for (size_t i = 0; i < lines.size(); i++)
      if (lines[i].shown && lines[i].value && lines[i].place && lines[i].place->kind == Node::name && removable(i) &&
          !effects[i].memory && rows[lines[i].source][@"stackOffset"])
        moves.insert(i);
    for (bool again = true; again;) {
      again = false;
      Names read;
      for (size_t i = 0; i < lines.size(); i++)
        if (lines[i].shown && !moves.contains(i) && ir(i) != "leave.jump") read |= effects[i].reads;
      for (auto it = moves.begin(); it != moves.end();)
        if (read[index.at(lines[*it].place->text)]) it = moves.erase(it), again = true;
        else ++it;
    }
    for (const size_t i : moves) {
      hide(lines[i], @"Sets a stack address that no shown line reads.");
      effects[i] = {};
    }
  }

  // Values that nothing reads, such as x0 = 7 before return 7.
  template <class Hide> void foldUnread(const Hide &hide) {
    for (bool again = true; again;) {
      again = false;
      for (size_t i = 0; i < lines.size(); i++) {
        Line &line = lines[i];
        if (!line.shown || !line.value || !line.place || line.place->kind != Node::name || effects[i].memory ||
            !removable(i) || !line.comment.empty() || unusable[index.at(line.place->text)]) continue;
        std::vector<size_t> used;
        readers(i, index.at(line.place->text), used);
        if (!used.empty()) continue;
        hide(line, @"No later line reads this value.");
        effects[i] = {};
        again = true;
      }
    }
  }

public:
  Values(std::vector<Line> &lines, NSArray<NSDictionary *> *rows, const std::map<Text, Type> &types)
      : lines(lines), rows(rows), types(types) {}
  // On the final display lines, recover the same edges without redoing
  // expression analysis. Each entry is a definition index, or n when a
  // read has no unique origin (including paths with no assignment).
  bool displayEdges() { return connect(true); }
  std::vector<size_t> origins(const std::map<size_t, Text> &definitions) const {
    const size_t n = lines.size(), unseen = n + 1;
    std::vector<size_t> in(n, unseen), work;
    for (size_t i = 0; i < n; ++i)
      if (!i || anywhere[i]) in[i] = n, work.push_back(i);
    while (!work.empty()) {
      const size_t i = work.back();
      work.pop_back();
      const size_t out = definitions.contains(i) ? i : in[i];
      for (size_t j : next[i]) {
        if (in[j] == out || in[j] == n) continue;
        in[j] = in[j] == unseen ? out : n;
        work.push_back(j);
      }
    }
    return in;
  }

  template <class Hide> NSArray *run(const Hide &hide) {
    if (types.empty() || types.size() > limit) return @[];
    for (const auto &[name, type] : types) index[name] = names.size(), names.push_back(name);
    for (size_t i = 0; i < lines.size(); i++)
      if (ir(i) == "variable" && !index.contains(variable(lines[i].whole))) return @[];
    if (!connect()) return @[];
    nameSlots();
    for (size_t i = 0; i < lines.size(); i++) effects.push_back(effectOf(i));
    // The engine names every register that is read after a call. If one is read
    // that it neither kept nor named, nothing is assumed about that register.
    for (size_t i = 0; i < lines.size(); i++) {
      if (!lines[i].shown || ir(i) != "unknown.call") continue;
      Names named;
      const Text code = withoutComments(lines[i].whole);
      if (const size_t equal = code.find(" = "); equal != Text::npos) mention(named, code.substr(0, equal));
      for (size_t v = 0; v < names.size(); v++) {
        if (!effects[i].writes[v] || named[v] || unusable[v]) continue;
        std::vector<size_t> used;
        readers(i, v, used);
        for (const size_t u : used)
          if (lines[u].value || lines[u].call || known(ir(u))) unusable.set(v);
      }
    }
    foldSaves(hide);
    for (bool again = true; again;) {
      again = false;
      for (size_t i = lines.size(); i-- > 0;) again |= fold(i);
    }
    foldPointers(hide);
    foldUnread(hide);
    std::set<Text> shown;
    for (size_t i = 0; i < lines.size(); i++)
      if (lines[i].shown && ir(i) != "variable") eachWord(withoutComments(written(lines[i])), [&](const Text &w) { shown.insert(w); });
    for (size_t i = 0; i < first; i++)
      if (weak(i) == 0 && !shown.contains(variable(lines[i].whole))) hide(lines[i], @"No shown line uses this name.");
    NSMutableArray *out = NSMutableArray.array;
    for (const auto &[name, entry] : aliases)
      if (shown.contains(name)) [out addObject:entry];
    return out;
  }
};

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
    if (const Text name = Values::variable(text); !name.empty())
      types[name] = named(text.substr(0, text.find(' '))).value_or(Type{});
  }
  std::vector<Line> lines;
  for (NSUInteger i = 0; i < rows.count; i++) {
    const Text text = [rows[i][@"text"] UTF8String];
    if ([rows[i][@"ir"] isEqual:@"variable"])
      lines.push_back({.source = i, .whole = text, .from = {i}});
    else {
      lines.push_back(read(i, text, types));
      if ([rows[i][@"ir"] isEqual:@"unknown.call"]) readCall(lines.back(), rows[i], types);
    }
  }
  NSMutableArray *hidden = NSMutableArray.array;
  const auto modeled = [&](const Line &line) { return weakness(rows[line.source][@"confidence"]) == 0; };
  const auto hide = [&](Line &line, NSString *reason) {
    line.shown = false;
    for (const size_t source : line.from)
      [hidden addObject:@{@"line" : @(source), @"reason" : reason}];
  };
  NSArray *names = Values(lines, rows, types).run(hide);
  for (size_t i = 0; i < lines.size(); i++) {
    Line &line = lines[i];
    if (!line.shown) continue;
    if (line.jump && line.comment.empty() && modeled(line) && continuesAt(lines, i, line.target))
      hide(line, @"The next line is where this jump goes.");
    // if (c) goto A; goto B; A:   becomes   if (!c) goto B; A:
    if (line.branch && line.value && line.comment.empty() && i + 1 < lines.size() && lines[i + 1].shown && lines[i + 1].jump &&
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
  // An indirect jump does not name the blocks that it may go to.
  const bool table = std::any_of(lines.begin(), lines.end(), [&](const Line &l) { return [rows[l.source][@"ir"] isEqual:@"leave.jump"]; });
  for (auto &line : lines)
    if (line.shown && !table && !line.label.empty() && line.comment.empty() && modeled(line) && !targets.contains(line.label))
      hide(line, @"No jump goes to this label.");
  NSMutableArray *out = NSMutableArray.array;
  for (const auto &line : lines) {
    if (!line.shown) continue;
    const Text text = written(line);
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
  return @{@"status" : @"available", @"lines" : out, @"hidden" : hidden, @"names" : names};
}

static void renameLine(NSMutableDictionary *line, NSDictionary *names) {
  const Text text = [line[@"text"] UTF8String];
  Text out;
  for (size_t i = 0; i < text.size();) {
    if (text.compare(i, 2, "/*") == 0) {
      const size_t end = text.find("*/", i + 2);
      const size_t next = end == Text::npos ? text.size() : end + 2;
      out.append(text, i, next - i);
      i = next;
    } else if (isWord(text[i])) {
      size_t end = i + 1;
      while (end < text.size() && isWord(text[end])) ++end;
      const Text word = text.substr(i, end - i);
      NSString *replacement = names[utf8(word)];
      out += replacement ? replacement.UTF8String : word;
      i = end;
    } else out += text[i++];
  }
  if (out != text && weakness(line[@"confidence"]) < 2) {
    line[@"text"] = utf8(out);
    line[@"confidence"] = @"inferred";
  }
}

// Split only plain temporaries whose writes are all direct scalar field
// loads. One ambiguous read keeps the original name for the whole local.
static NSDictionary *splitLocals(NSArray *lines, NSArray *rows, NSDictionary *params) {
  struct Local {
    size_t declaration;
    std::map<size_t, Text> fields;
    std::vector<size_t> reads;
    bool blocked = false;
  };
  std::map<Text, Local> locals;
  std::set<Text> used;
  std::vector<Line> display;
  const std::map<Text, Type> types;
  for (NSUInteger i = 0; i < lines.count; ++i) {
    NSDictionary *line = lines[i];
    const Text text = [line[@"text"] UTF8String];
    const Text code = withoutComments(text);
    if (weakness(line[@"confidence"]) > 1 || code.find_first_of("\"'") != Text::npos ||
        code.find("memcpy(") != Text::npos) return @{};
    for (NSNumber *index in line[@"from"]) {
      NSDictionary *row = rows[index.unsignedIntegerValue];
      if ([row[@"ir"] hasPrefix:@"unknown."] || [row[@"ir"] isEqual:@"leave.jump"] || row[@"switch"]) return @{};
    }
    NSNumber *first = [line[@"from"] firstObject];
    NSDictionary *row = rows[first.unsignedIntegerValue];
    display.push_back(read(first.unsignedIntegerValue, text, types));
    const bool variable = [row[@"ir"] isEqual:@"variable"];
    if (variable && code.starts_with("uint64_t ") && code.find('=') == Text::npos)
      locals.emplace(Values::variable(code), Local{i});
    const size_t equal = code.find(" = ");
    const Text lhs = equal == Text::npos ? "" : code.substr(0, equal);
    eachWord(code, [&](const Text &word) {
      used.insert(word);
      auto it = locals.find(word);
      if (variable || it == locals.end()) return;
      Local &local = it->second;
      if (word != lhs) {
        local.reads.push_back(i);
        return;
      }
      NSDictionary *field = row[@"field"];
      if (![row[@"ir"] isEqual:@"memory.load"] || !field) {
        local.blocked = true;
        return;
      }
      NSString *base = params[field[@"register"]][@"suggestedName"];
      NSString *member = [[field[@"expression"] componentsSeparatedByString:@"->"] lastObject];
      if (!base || !member || code.substr(equal + 3) != Text(base.UTF8String) + "->" + member.UTF8String + ";")
        local.blocked = true;
      else local.fields[i] = Text(base.UTF8String) + "_" + member.UTF8String;
    });
  }
  Values flow(display, rows, types);
  if (!flow.displayEdges()) return @{};
  NSMutableDictionary *splits = NSMutableDictionary.dictionary;
  for (const auto &[reg, local] : locals) {
    if (local.blocked || local.fields.size() < 2 || local.reads.empty()) continue;
    const auto origin = flow.origins(local.fields);
    std::map<size_t, NSMutableOrderedSet *> uses;
    for (const auto &[i, field] : local.fields) uses[i] = NSMutableOrderedSet.orderedSet;
    bool unique = true;
    for (size_t i : local.reads) {
      if (!uses.contains(origin[i])) { unique = false; break; }
      [uses.at(origin[i]) addObject:@(i)];
    }
    if (!unique) continue;
    NSMutableArray *entries = NSMutableArray.array, *names = NSMutableArray.array;
    for (const auto &[i, field] : local.fields) {
      Text name = field;
      if (!used.insert(name).second) {
        name += "_" + std::to_string(i);
        while (!used.insert(name).second) name += "_";
      }
      NSString *alias = utf8(name);
      [names addObject:alias];
      [entries addObject:@{@"name": alias, @"definition": @(i), @"uses": uses.at(i).array}];
      NSDictionary *binding = @{utf8(reg): alias};
      renameLine(lines[i], binding);
      for (NSNumber *use in uses.at(i)) renameLine(lines[use.unsignedIntegerValue], binding);
    }
    renameLine(lines[local.declaration], @{utf8(reg): [names componentsJoinedByString:@", "]});
    splits[utf8(reg)] = entries;
  }
  return splits;
}

// A folded write no longer reuses the local. Recognize one exception to
// single assignment: a zero initializer followed by a unit-step do loop
// whose closing comparison tests the updated value.
static NSDictionary *nameLocals(NSArray *lines, NSArray *rows, NSDictionary *params) {
  std::set<Text> declared, used, invalid, written;
  std::map<Text, Text> choices;
  bool entry = true, hasCall = false;
  Text previous, counter;
  for (NSUInteger i = 0; i < lines.count; ++i) {
    NSDictionary *line = lines[i];
    const Text code = withoutComments([line[@"text"] UTF8String]);
    NSNumber *first = [line[@"from"] firstObject];
    NSDictionary *source = rows[first.unsignedIntegerValue];
    const bool call = [source[@"ir"] isEqual:@"unknown.call"];
    if (call) {
      hasCall = true;
      NSArray *kept = source[@"call"][@"kept"];
      if (![kept isKindOfClass:NSArray.class]) return @{};
      for (const Text &reg : declared)
        if (![kept containsObject:utf8(reg)]) invalid.insert(reg);
      // Keep the entire call verbatim, including argument and effect notes.
      eachWord(code, [&](const Text &word) { invalid.insert(word); used.insert(word); });
      entry = false;
      previous.clear();
      continue;
    }
    if (weakness(line[@"confidence"]) > 1 || code.find_first_of("\"'") != Text::npos ||
        code.find("memcpy(") != Text::npos) return @{};
    if (code.find_first_of("{}:") != Text::npos || code.starts_with("goto ") || code.starts_with("if ")) {
      counter.clear();
      if (entry && code == "do {" && previous.ends_with(" = 0;"))
        counter = previous.substr(0, previous.size() - 5);
      entry = false;
    }
    previous = code;
    for (NSNumber *index in line[@"from"])
      if ([rows[index.unsignedIntegerValue][@"ir"] hasPrefix:@"unknown."]) return @{};
    eachWord(code, [&](const Text &word) { used.insert(word); });
    const bool variable = [source[@"ir"] isEqual:@"variable"];
    if (variable && code.starts_with("uint64_t ")) declared.insert(Values::variable(code));
    const size_t equal = code.find(" = ");
    const Text lhs = variable ? Values::variable(code) : code.substr(0, equal);
    if (equal != Text::npos && declared.contains(lhs)) {
      NSDictionary *param = params[utf8(lhs)];
      // A retained entry initializer for a saved register is harmless
      // only if no visible line reads it before the first assignment.
      if (variable && !param && code == "uint64_t " + lhs + " = in_" + lhs + ";") continue;
      if (!written.insert(lhs).second) {
        const bool step = lhs == counter && code == lhs + " = " + lhs + " + 1;" && i + 1 < lines.count;
        const Text next = step ? withoutComments([lines[i + 1][@"text"] UTF8String]) : "";
        if (step && next.starts_with("} while (" + lhs + " < ") && next.ends_with(");"))
          choices[lhs] = "loopIndex";
        else invalid.insert(lhs);
      }
      const Text input = code.ends_with(";") ? code.substr(equal + 3, code.size() - equal - 4) : "";
      if (variable && param) {
        NSString *name = param[@"suggestedName"] ?: param[@"name"];
        choices[lhs] = Text(name.UTF8String) + ([param[@"suggestedType"] hasSuffix:@"*"] ? "Address" : "Value");
      } else if (entry && params[utf8(input)]) {
        if (choices.contains(input) && !invalid.contains(input) && input != lhs)
          choices[lhs] = choices.at(input) + "Copy";
      } else if (entry && [source[@"ir"] isEqual:@"memory.load"] && source[@"field"]) {
        NSDictionary *field = source[@"field"];
        NSString *base = params[field[@"register"]][@"suggestedName"];
        NSString *member = [[field[@"expression"] componentsSeparatedByString:@"->"] lastObject];
        if (base && member && code.substr(equal + 3) == Text(base.UTF8String) + "->" + member.UTF8String + ";")
          choices[lhs] = Text(base.UTF8String) + "_" + member.UTF8String;
      }
    }
    if (!variable) eachWord(code, [&](const Text &word) {
      if (declared.contains(word) && !written.contains(word)) invalid.insert(word);
    });
  }
  NSMutableDictionary *names = NSMutableDictionary.dictionary;
  for (const auto &[reg, name] : choices)
    if ((hasCall || !name.ends_with("Copy")) && !invalid.contains(reg) && used.insert(name).second)
      names[utf8(reg)] = utf8(name);
  if (!names.count) return names;
  for (NSMutableDictionary *line in lines) renameLine(line, names);
  return names;
}

// Bind only entry initializers and field expressions identified by the
// backend. A register may be overwritten later, even on the first line.
static NSDictionary *typedView(NSDictionary *report, NSDictionary *view) {
  NSDictionary *signature = report[@"signature"];
  NSString *prototype = signature[@"suggestedPrototype"];
  if (![prototype isKindOfClass:NSString.class] || ![view[@"status"] isEqual:@"available"])
    return @{@"status": @"unavailable", @"reason": @"No suggested prototype and readable body are available together."};
  NSMutableDictionary *params = NSMutableDictionary.dictionary;
  for (NSDictionary *param in signature[@"parameters"]) {
    // An imported int role describes a callee's use of the low bits only.
    if ([param[@"suggestedType"] isEqual:@"int"])
      return @{@"status": @"unavailable", @"reason": @"A suggested parameter could truncate an incoming register."};
    params[param[@"register"]] = param;
  }
  NSMutableOrderedSet *declarations = NSMutableOrderedSet.orderedSet;
  for (NSDictionary *layout in report[@"candidates"]) [declarations addObject:layout[@"declaration"]];
  for (NSString *decl in report[@"referencedDeclarations"]) [declarations addObject:decl];

  NSArray *rows = report[@"bestEffort"][@"lines"];
  NSMutableArray *lines = NSMutableArray.array;
  for (NSDictionary *line in view[@"lines"]) {
    NSString *text = line[@"text"];
    for (NSNumber *index in line[@"from"]) {
      NSDictionary *row = rows[index.unsignedIntegerValue];
      NSDictionary *field = row[@"field"];
      if (field) {
        NSDictionary *param = params[field[@"register"]];
        NSString *name = param[@"name"];
        NSString *expr = field[@"expression"];
        if (!param[@"suggestedName"] || ![expr hasPrefix:[name stringByAppendingString:@"->"]] || ![text containsString:expr])
          return @{@"status": @"unavailable", @"reason": @"A field could not be bound to a parameter."};
        NSString *named = [param[@"suggestedName"] stringByAppendingString:[expr substringFromIndex:name.length]];
        text = [text stringByReplacingOccurrencesOfString:expr withString:named];
      } else if ([row[@"ir"] isEqual:@"variable"]) {
        for (NSString *reg in params) {
          NSString *initializer = [NSString stringWithFormat:@"uint64_t %@ = in_%@;", reg, reg];
          if (![text isEqual:initializer]) continue;
          NSDictionary *param = params[reg];
          NSString *cast = [param[@"suggestedType"] hasSuffix:@"*"] ? @"(uintptr_t)" : @"";
          text = [NSString stringWithFormat:@"uint64_t %@ = %@%@;", reg, cast, param[@"suggestedName"] ?: param[@"name"]];
          break;
        }
      }
    }
    NSMutableDictionary *out = [line mutableCopy];
    out[@"text"] = text;
    if (![text isEqual:line[@"text"]] && weakness(line[@"confidence"]) == 0) out[@"confidence"] = @"inferred";
    [lines addObject:out];
  }
  NSMutableDictionary *result = [view mutableCopy];
  result[@"localNames"] = nameLocals(lines, rows, params);
  result[@"splitLocals"] = splitLocals(lines, rows, params);
  result[@"lines"] = lines;
  result[@"prototype"] = prototype;
  result[@"declarations"] = declarations.array;
  result[@"confidence"] = @"inferred";
  return result;
}
} // namespace ghost::readable

extern "C" char *ghost_readable_function(const char *document) {
  @autoreleasepool {
    NSData *bytes = document ? [NSData dataWithBytes:document length:strlen(document)] : nil;
    NSMutableDictionary *report = bytes ? [NSJSONSerialization JSONObjectWithData:bytes options:NSJSONReadingMutableContainers error:nil] : nil;
    if (![report isKindOfClass:NSMutableDictionary.class] || ![report[@"bestEffort"] isKindOfClass:NSMutableDictionary.class])
      return document ? strdup(document) : nullptr;
    try {
      NSDictionary *view = ghost::readable::view(report[@"bestEffort"]);
      report[@"bestEffort"][@"readable"] = view;
      if (report[@"signature"]) report[@"bestEffort"][@"typedReadable"] = ghost::readable::typedView(report, view);
    } catch (const std::exception &e) {
      report[@"bestEffort"][@"readable"] = @{@"status" : @"unavailable", @"reason" : @(e.what())};
    }
    return ghost::SnapshotJSON::encode(report);
  }
}
