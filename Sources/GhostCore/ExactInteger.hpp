#pragma once
#include "WideArithmetic.hpp"
#include <array>
#include <bit>
#include <memory>
// Integer instructions outside decode(), as expression trees. The same tree
// prints as C and folds constants. Only the best-effort pass uses this file, so
// it can never change what counts as fully modeled.
namespace ghost::scalar {
struct Exact {
  enum Node { input, literal, condition, add, sub, mul, bitAnd, bitOr, bitXor, shl, shr, sar,
              eq, ult, uge, slt, choose, resize, extend, clz };
  Node node;
  unsigned bits;  // width of the value, 1 for a comparison
  U value = 0;    // literal, or the index of the operand
  Vec<Exact> kids = {};
};
namespace exact {
inline Exact number(U value, unsigned bits) { return {Exact::literal, bits, truncate(value, bits)}; }
inline bool isNumber(const Exact &e) { return e.node == Exact::literal; }
inline bool isNumber(const Exact &e, U value) { return isNumber(e) && e.value == value; }
inline Exact binary(Exact::Node node, const Exact &a, const Exact &b) {
  require(a.bits == b.bits, "inconsistent expression operand widths");
  return {node, node >= Exact::eq && node <= Exact::slt ? 1 : a.bits, 0, {a, b}};
}
// Zero-extend or truncate.
inline Exact resize(const Exact &e, unsigned bits) {
  if (e.bits == bits) return e;
  if (isNumber(e)) return number(e.value, bits);
  if (e.node == Exact::resize && (bits <= e.bits || e.kids[0].bits <= e.bits)) return resize(e.kids[0], bits);
  return {Exact::resize, bits, 0, {e}};
}
// Sign-extend from the whole width of the operand: 8, 16, 32 or 64 bits.
inline Exact extend(const Exact &e, unsigned bits) {
  return e.bits == bits ? e : Exact{Exact::extend, bits, 0, {e}};
}
inline Exact add(const Exact &a, const Exact &b) { return isNumber(b, 0) ? a : isNumber(a, 0) ? b : binary(Exact::add, a, b); }
inline Exact sub(const Exact &a, const Exact &b) { return isNumber(b, 0) ? a : binary(Exact::sub, a, b); }
inline Exact both(const Exact &a, const Exact &b) {
  if (isNumber(a, 0) || isNumber(b, 0)) return number(0, a.bits);
  return isNumber(b, truncate(~U{0}, b.bits)) ? a : binary(Exact::bitAnd, a, b);
}
inline Exact either(const Exact &a, const Exact &b) { return isNumber(b, 0) ? a : isNumber(a, 0) ? b : binary(Exact::bitOr, a, b); }
inline Exact differ(const Exact &a, const Exact &b) { return isNumber(b, 0) ? a : binary(Exact::bitXor, a, b); }
inline Exact invert(const Exact &a) { return binary(Exact::bitXor, a, number(~U{0}, a.bits)); }
inline Exact shift(Exact::Node node, const Exact &a, const Exact &by) {
  return isNumber(by, 0) ? a : Exact{node, a.bits, 0, {a, by}};
}
inline Exact shift(Exact::Node node, const Exact &a, unsigned by) { return shift(node, a, number(by, 32)); }
inline Exact choose(const Exact &test, const Exact &a, const Exact &b) {
  return {Exact::choose, a.bits, 0, {test, a, b}};
}
inline Exact isZero(const Exact &a) { return binary(Exact::eq, a, number(0, a.bits)); }
inline Exact bit(const Exact &a, unsigned at) {
  return resize(both(shift(Exact::shr, a, at), number(1, a.bits)), 1);
}
inline Exact top(const Exact &a) { return bit(a, a.bits - 1); }
inline int64_t asSigned(U value, unsigned bits) {
  const U sign = signBit(bits);
  return int64_t((truncate(value, bits) ^ sign) - sign);
}
// No value when the tree depends on a condition or a shift is out of range.
inline std::optional<U> evaluate(const Exact &e, const Vec<U> &args) {
  if (e.node == Exact::input) return args.at(e.value);
  if (e.node == Exact::literal) return e.value;
  if (e.node == Exact::condition) return {};
  const auto a = evaluate(e.kids[0], args);
  if (!a) return {};
  if (e.node == Exact::choose) return evaluate(e.kids[*a ? 1 : 2], args);
  const unsigned from = e.kids[0].bits;
  if (e.node == Exact::resize) return truncate(*a, e.bits);
  if (e.node == Exact::extend) return truncate(U(asSigned(*a, from)), e.bits);
  if (e.node == Exact::clz) return from == 32 ? std::countl_zero(uint32_t(*a)) : std::countl_zero(*a);
  const auto b = evaluate(e.kids[1], args);
  if (!b) return {};
  const bool shifts = e.node == Exact::shl || e.node == Exact::shr || e.node == Exact::sar;
  if (shifts && *b >= e.bits) return {};
  switch (e.node) {
  case Exact::add: return truncate(*a + *b, e.bits);
  case Exact::sub: return truncate(*a - *b, e.bits);
  case Exact::mul: return truncate(*a * *b, e.bits);
  case Exact::bitAnd: return *a & *b;
  case Exact::bitOr: return *a | *b;
  case Exact::bitXor: return *a ^ *b;
  case Exact::shl: return truncate(*a << *b, e.bits);
  case Exact::shr: return *a >> *b;
  case Exact::sar: return truncate(U(asSigned(*a, e.bits) >> *b), e.bits);
  case Exact::eq: return *a == *b;
  case Exact::ult: return *a < *b;
  case Exact::uge: return *a >= *b;
  case Exact::slt: return asSigned(*a, from) < asSigned(*b, from);
  default: return {};
  }
}
// C text. Every variable is a uint64_t. Arithmetic narrower than 32 bits is
// promoted by C and cut back by a cast.
inline Str text(const Exact &e, const Vec<Str> &args, const Str &predicate, bool nested = false) {
  auto kid = [&](size_t k) { return text(e.kids[k], args, predicate, true); };
  auto wrap = [&](const Str &s) { return nested ? "(" + s + ")" : s; };
  auto type = [](unsigned bits, bool isSigned) { return "(" + Str(isSigned ? "" : "u") + "int" + std::to_string(bits) + "_t)"; };
  auto literal = [](U value, unsigned bits) {
    if (value < 0x10000) return cLiteral(value, bits);
    char hex[24];
    std::snprintf(hex, sizeof hex, "0x%llx", static_cast<unsigned long long>(value));
    return hex + Str(bits == 64 ? "ull" : "u");
  };
  auto bare = [&](size_t k) { return "(" + text(e.kids[k], args, predicate) + ")"; };
  static const std::map<Exact::Node, Str> symbols = {
      {Exact::add, "+"}, {Exact::sub, "-"}, {Exact::mul, "*"}, {Exact::bitAnd, "&"}, {Exact::bitOr, "|"},
      {Exact::bitXor, "^"}, {Exact::shl, "<<"}, {Exact::shr, ">>"}, {Exact::eq, "=="}, {Exact::ult, "<"},
      {Exact::uge, ">="}};
  switch (e.node) {
  case Exact::input: return args.at(e.value);
  case Exact::literal: return literal(e.value, e.bits);
  case Exact::condition: return wrap(predicate);
  case Exact::clz:
    // The ISA defines zero, the compiler builtins require a nonzero input.
    return wrap(kid(0) + " ? " + (e.bits == 32 ? "__builtin_clz" : "__builtin_clzll") +
                bare(0) + " : " + std::to_string(e.bits) + "u");
  case Exact::choose: return wrap(kid(0) + " ? " + kid(1) + " : " + kid(2));
  case Exact::resize:
    if (e.bits == 1) return wrap(kid(0) + " != 0"); // only ever 0 or 1 here
    return type(e.bits, false) + bare(0);
  case Exact::extend: return type(e.bits, false) + type(e.kids[0].bits, true) + bare(0);
  case Exact::sar: return type(e.bits, false) + "(" + type(e.bits, true) + bare(0) + " >> " + kid(1) + ")";
  case Exact::slt: return wrap(type(e.kids[0].bits, true) + bare(0) + " < " + type(e.kids[0].bits, true) + bare(1));
  default: break;
  }
  const Str plain = kid(0) + " " + symbols.at(e.node) + " " + kid(1);
  const bool compares = e.node >= Exact::eq && e.node <= Exact::slt;
  return compares || e.bits >= 32 ? wrap(plain) : type(e.bits, false) + "(" + plain + ")";
}
} // namespace exact
// Each flag separately. `flags` keeps the ones that a later line reads at
// their architectural places: N Z C V in bits 3 to 0 on A64, as in the
// immediate of CCMP, and CF, ZF, SF and OF in bits 0, 6, 7 and 11 on x86.
enum FlagBit : unsigned { flagCarry = 1, flagZero = 2, flagSign = 4, flagOverflow = 8, flagAll = 15 };
struct FlagValues {
  Vec<Str> args;                             // operands of the trees
  std::array<std::optional<Exact>, 4> value; // carry, zero, sign, overflow
  unsigned keeps = 0;                        // flags left as they were
  std::optional<Exact> unchangedIf;          // a shift by zero changes nothing
  std::optional<unsigned> otherwise;         // CCMP: these flags when its condition is false
  unsigned defined() const {
    unsigned mask = 0;
    for (unsigned k = 0; k < 4; k++)
      if (value[k]) mask |= 1u << k;
    return mask;
  }
};
inline unsigned flagPlace(unsigned k, bool arm) {
  return arm ? std::array{1u, 2u, 3u, 0u}[k] : std::array{0u, 6u, 7u, 11u}[k];
}
inline U flagMask(unsigned mask, bool arm) {
  U out = 0;
  for (unsigned k = 0; k < 4; k++)
    if (mask >> k & 1) out |= U{1} << flagPlace(k, arm);
  return out;
}
// Flags that a condition reads. None for x86 overflow and parity, which stay
// outside the model.
inline unsigned flagsRead(const Str &relation, bool arm) {
  if (relation == "eq" || relation == "ne") return flagZero;
  if (relation == "ult" || relation == "uge") return flagCarry;
  if (relation == "ule" || relation == "ugt") return flagCarry | flagZero;
  if (relation == "slt" || relation == "sge") return flagSign | flagOverflow;
  if (relation == "sle" || relation == "sgt") return flagSign | flagOverflow | flagZero;
  if (relation == "mi" || relation == "pl") return flagSign;
  if (arm && (relation == "overflow" || relation == "no-overflow")) return flagOverflow;
  return 0;
}
inline Str flagPredicate(const Str &relation, bool arm) {
  auto test = [&](unsigned mask, bool set) {
    return "(flags & " + std::to_string(flagMask(mask, arm)) + ") " + (set ? "!=" : "==") + " 0";
  };
  auto less = [&](bool yes) {
    return Str(arm ? "((flags >> 3 ^ flags) & 1) " : "((flags >> 4 ^ flags) & 128) ") + (yes ? "!=" : "==") + " 0";
  };
  if (relation == "eq" || relation == "ne") return test(flagZero, relation == "eq");
  if (relation == "ult" || relation == "uge") return test(flagCarry, (relation == "ult") != arm);
  if (relation == "ule" || relation == "ugt")
    return arm ? "(flags & 6) " + Str(relation == "ugt" ? "==" : "!=") + " 2" : test(flagCarry | flagZero, relation == "ule");
  if (relation == "slt" || relation == "sge") return less(relation == "slt");
  if (relation == "sle") return test(flagZero, true) + " || " + less(true);
  if (relation == "sgt") return test(flagZero, false) + " && " + less(false);
  if (relation == "mi" || relation == "pl") return test(flagSign, relation == "mi");
  return test(flagOverflow, relation == "overflow");
}
inline Str exactRelation(const Str &condition, bool arm) {
  if (auto known = relationFor(condition, arm); !known.empty()) return known;
  if (arm) {
    const Str c = condition.starts_with("b.") ? condition.substr(2) : condition;
    return c == "mi" ? "mi" : c == "pl" ? "pl" : c == "vs" ? "overflow" : c == "vc" ? "no-overflow" : "";
  }
  return condition == "s" ? "mi" : condition == "ns" ? "pl" : "";
}
// The flags of L - R, L + R (with a carry in) or a logical result L.
inline std::array<std::optional<Exact>, 4> compareFlags(Flags kind, const Exact &l, const Exact &r, bool arm,
                                                        const std::optional<Exact> &carry = {}) {
  using namespace exact;
  const unsigned bits = l.bits;
  if (logical(kind)) return {number(0, 1), isZero(l), top(l), number(0, 1)};
  const bool adds = kind == Flags::add || kind == Flags::increment;
  if (!adds && kind != Flags::subtract && kind != Flags::decrement) return {};
  Exact result = adds ? add(l, r) : sub(l, r), out = adds ? binary(Exact::ult, result, l)
                                                         : binary(arm ? Exact::uge : Exact::ult, l, r);
  if (carry) {
    // `carry` is added, or on x86 and A64 alike subtracted as a borrow.
    const auto in = resize(*carry, bits);
    const auto equal = both(resize(*carry, bits), resize(binary(Exact::eq, adds ? result : l, adds ? l : r), bits));
    const auto wraps = resize(adds ? out : binary(Exact::ult, l, r), bits);
    if (adds) {
      // L + R wraps, or it is all ones and the carry wraps it.
      const auto full = both(in, resize(binary(Exact::eq, result, number(~U{0}, bits)), bits));
      out = resize(either(wraps, full), 1);
    } else {
      const auto borrow = either(wraps, equal);
      out = arm ? isZero(borrow) : resize(borrow, 1);
    }
    result = adds ? add(result, in) : sub(result, in);
  }
  const auto overflow = adds ? both(differ(l, result), differ(r, result)) : both(differ(l, r), differ(l, result));
  std::array<std::optional<Exact>, 4> values = {out, carry || adds ? isZero(result) : binary(Exact::eq, l, r),
                                                top(result), top(overflow)};
  if (kind == Flags::increment || kind == Flags::decrement) values[0].reset();
  return values;
}
struct Operands {
  bool arm;
  Vec<Str> args;
  Exact variable(const Str &name) {
    if (immediate(name)) return exact::number(std::stoull(name.substr(1)), 64);
    auto at = std::find(args.begin(), args.end(), name);
    if (at == args.end()) at = args.insert(args.end(), name);
    return {Exact::input, 64, U(at - args.begin())};
  }
  // A named register at its own width. Empty for SP and anything unusual.
  std::optional<Exact> read(const Str &r) {
    const auto c = besteffort::carrier(r, arm);
    const unsigned bits = besteffort::registerBits(r, arm);
    if (arm && (r == "xzr" || r == "wzr")) return exact::number(0, r[0] == 'x' ? 64 : 32);
    if (c.kind != besteffort::Carrier::value || c.name == "flags" || c.name == "sp" || c.name == "rsp" ||
        (arm && c.name[0] != 'x') || c.name.starts_with("xmm") || !bits || bits > 64)
      return {};
    const auto whole = variable(c.name);
    if (!arm && r.size() == 2 && r[1] == 'h') return exact::resize(exact::shift(Exact::shr, whole, 8), 8);
    return exact::resize(whole, bits);
  }
};
// The flags that an operation sets, for a line that reads them as bits.
inline std::optional<FlagValues> flagValues(const Op &op, bool arm) {
  using namespace exact;
  if (op.flagValues) return *op.flagValues;
  const auto kind = op.code == "compare" ? Flags::subtract : op.flagOutput;
  if (kind == Flags::unchanged || kind == Flags::multiply) return {};
  const unsigned bits = op.flagBits ? op.flagBits : op.valueBits;
  Operands from{arm, {}};
  std::optional<Exact> side[2];
  Op plain = op;
  plain.definesFlags = false;
  for (const auto &effect : effects(plain)) {
    if (effect.dest != "cmp_l" && effect.dest != "cmp_r") continue;
    std::optional<Exact> tree;
    if (effect.tree) {
      auto rename = [&](auto &self, const Exact &e) -> Exact {
        if (e.node == Exact::input) return from.variable(effect.args.at(e.value));
        Exact out = e;
        for (auto &kid : out.kids) kid = self(self, kid);
        return out;
      };
      tree = resize(rename(rename, *effect.tree), bits);
    } else {
      auto arg = [&](size_t k) { return resize(from.variable(effect.args.at(k)), bits); };
      static const std::map<Str, Exact::Node> codes = {
          {"and", Exact::bitAnd}, {"or", Exact::bitOr}, {"or.low8", Exact::bitOr}, {"xor", Exact::bitXor}};
      if (effect.code == "copy") tree = arg(0);
      else if (const auto code = codes.find(effect.code); code != codes.end() && effect.args.size() == 2)
        tree = binary(code->second, arg(0), arg(1));
    }
    if (!tree) return {};
    side[effect.dest == "cmp_r"] = tree;
  }
  if (!side[0] || !side[1]) return {};
  FlagValues out;
  out.value = compareFlags(kind, *side[0], *side[1], arm);
  out.args = from.args;
  if (kind == Flags::increment || kind == Flags::decrement) out.keeps = flagCarry;
  return out;
}
// `flags = ...` with the wanted flags only.
inline Effect packFlags(FlagValues f, unsigned wanted, bool arm) {
  using namespace exact;
  Operands from{arm, f.args};
  auto all = number(0, 64);
  for (unsigned k = 0; k < 4; k++)
    if ((wanted >> k & 1) && f.value[k])
      all = either(all, shift(Exact::shl, resize(*f.value[k], 64), flagPlace(k, arm)));
  if (const unsigned keep = f.keeps & wanted)
    all = either(all, both(from.variable("flags"), number(flagMask(keep, arm), 64)));
  if (f.otherwise)
    all = choose({Exact::condition, 1}, all, number(*f.otherwise & flagMask(wanted, arm), 64));
  if (f.unchangedIf) all = choose(*f.unchangedIf, from.variable("flags"), all);
  if (from.args.empty()) return {"flags", "copy", {"#" + std::to_string(evaluate(all, {}).value_or(0))}, 64};
  return {"flags", "integer-flags", from.args, 64, std::make_shared<Exact>(all)};
}
// Flags of an x86 shift by a constant that is not zero after masking.
inline FlagValues shiftFlags(const Str &code, const Exact &value, const Exact &result, U count, Vec<Str> args) {
  using namespace exact;
  FlagValues out;
  out.args = std::move(args);
  const unsigned bits = value.bits;
  if (code == "shl" ? count <= bits : code == "shr" ? count <= bits : true) {
    if (code == "shl") out.value[0] = bit(value, bits - count);
    else out.value[0] = code == "ashr" && count > bits ? top(value) : bit(value, count - 1);
  }
  out.value[1] = isZero(result);
  out.value[2] = top(result);
  if (count == 1)
    out.value[3] = code == "ashr" ? number(0, 1) : code == "shr" ? top(value) : top(differ(value, result));
  return out;
}
// The instruction as one or two steps, by the rules of wideSteps. `scratch` is
// a register that stands for a loaded operand: a narrow result replaces all of
// it, because only its low part is stored.
inline Vec<Op> integerSteps(const Ins &i, bool arm, const Str &scratch = "") {
  using namespace exact;
  using N = Exact;
  if (i.needsRelocation) return {};
  const auto parts = besteffort::splitOperands(i.operands);
  const auto &m = i.mnemonic;
  if (parts.empty() && m != "cwde") return {};
  Operands from{arm, {}};
  Op op{i.va};
  op.code = "integer-" + m;
  op.reason.clear();
  op.valueBits = 64;
  op.armCondition = arm;
  // Conditions print through cmp_l and cmp_r until resolveFlags has run.
  bool conditional = false;
  auto when = [&](const Str &name) -> std::optional<Exact> {
    op.relation = exactRelation(name, arm);
    if (op.relation.empty()) return {};
    conditional = op.conditional = true;
    return Exact{N::condition, 1};
  };
  Vec<std::pair<Str, Exact>> results;
  auto finish = [&]() -> Vec<Op> {
    if (conditional) {
      from.args.push_back("cmp_l");
      from.args.push_back("cmp_r");
    }
    for (auto &[dest, tree] : results) {
      Effect effect{dest, op.code, from.args, 64};
      if (from.args.empty()) {
        effect.code = "copy";
        effect.args = {"#" + std::to_string(evaluate(tree, {}).value_or(0))};
      } else
        effect.tree = std::make_shared<Exact>(resize(tree, 64));
      op.exact.push_back(std::move(effect));
    }
    op.args = from.args;
    if (op.flagValues) op.flagValues->args = from.args;
    return {op};
  };
  auto write = [&](const Str &r, const Exact &value) {
    const auto c = besteffort::carrier(r, arm);
    if (arm && (r == "xzr" || r == "wzr")) return true;
    if (c.kind != besteffort::Carrier::value || c.name == "sp" || c.name == "rsp" || c.name == "x30" ||
        besteffort::registerBits(r, arm) != value.bits || c.name.starts_with("xmm"))
      return false;
    auto wide = resize(value, 64);
    if (value.bits < 32 && c.name != scratch) {
      const unsigned at = r.size() == 2 && r[1] == 'h' ? 8 : 0;
      wide = either(both(from.variable(c.name), number(~(truncate(~U{0}, value.bits) << at), 64)), shift(N::shl, wide, at));
    }
    results.push_back({c.name, wide});
    return true;
  };
  // Operands of a comparison. Conditions print from these when every path
  // agrees on the kind.
  auto compare = [&](Flags kind, const Exact &l, const Exact &r) {
    op.flagOutput = kind;
    op.flagsClobbered = op.ownFlags = true;
    op.flagBits = l.bits;
    results.push_back({"cmp_l", l});
    results.push_back({"cmp_r", r});
  };
  auto registerBits = [&](size_t k) { return k < parts.size() ? besteffort::registerBits(parts[k], arm) : 0; };
  auto imm = [&](size_t k) { return k < parts.size() ? besteffort::integerText(parts[k]) : std::nullopt; };
  if (arm) {
    const unsigned bits = parts[0] == "wzr" ? 32 : parts[0] == "xzr" ? 64 : registerBits(0);
    if (bits != 32 && bits != 64) return {};
    // Register or immediate from operand k on, with its shift or extension.
    auto last = [&](size_t k) -> std::optional<Exact> {
      if (k >= parts.size() || parts.size() > k + 2) return {};
      Str how = k + 1 < parts.size() ? parts[k + 1] : "";
      U by = 0;
      if (const auto space = how.find(' '); space != Str::npos) {
        const auto n = besteffort::integerText(how.substr(space + 1));
        if (!n || *n < 0) return {};
        by = U(*n);
        how = how.substr(0, space);
      }
      if (by >= bits) return {};
      if (const auto n = imm(k)) {
        if (!how.empty() && how != "lsl") return {};
        return number(U(*n) << by, bits);
      }
      const auto value = from.read(parts[k]);
      if (!value) return {};
      static const std::map<Str, unsigned> widths = {{"b", 8}, {"h", 16}, {"w", 32}, {"x", 64}};
      if (how.starts_with("uxt") || how.starts_with("sxt")) {
        const auto width = widths.find(how.substr(3));
        if (width == widths.end() || width->second > value->bits || by > 4) return {};
        const auto low = resize(*value, width->second);
        if (width->second > bits) return {};
        return shift(N::shl, how[0] == 's' ? extend(low, bits) : resize(low, bits), unsigned(by));
      }
      if (value->bits != bits) return {};
      if (how.empty()) return value;
      if (how == "lsl") return shift(N::shl, *value, unsigned(by));
      if (how == "lsr") return shift(N::shr, *value, unsigned(by));
      if (how == "asr") return shift(N::sar, *value, unsigned(by));
      if (how == "ror")
        return by ? either(shift(N::shr, *value, unsigned(by)), shift(N::shl, *value, unsigned(bits - by))) : *value;
      return {};
    };
    auto same = [&](size_t k) -> std::optional<Exact> {
      if (k >= parts.size()) return {};
      const auto value = from.read(parts[k]);
      return value && value->bits == bits ? value : std::nullopt;
    };
    if (m == "clz" && parts.size() == 2) {
      const auto src = same(1);
      if (!src || !write(parts[0], Exact{N::clz, bits, 0, {*src}})) return {};
      return finish();
    }
    if (m == "cmp" || m == "cmn" || m == "tst") {
      const auto l = same(0), r = last(1);
      if (!l || !r) return {};
      if (m == "tst") compare(Flags::armLogic, both(*l, *r), number(0, bits));
      else compare(m == "cmp" ? Flags::subtract : Flags::add, *l, *r);
      return finish();
    }
    static const std::set<Str> plain = {"add", "sub", "and", "orr", "eor", "bic", "orn", "eon"};
    const bool sets = m == "adds" || m == "subs" || m == "ands" || m == "bics" || m == "negs";
    const Str base = sets ? m.substr(0, m.size() - 1) : m;
    if (plain.contains(base) || base == "neg" || base == "mvn") {
      const bool unary = base == "neg" || base == "mvn";
      const auto l = unary ? std::optional(number(0, bits)) : same(1);
      auto r = last(unary ? 1 : 2);
      if (!l || !r) return {};
      if (base == "bic" || base == "orn" || base == "eon") r = invert(*r);
      const auto value = base == "add" ? add(*l, *r) : base == "sub" || base == "neg" ? sub(*l, *r)
          : base == "and" || base == "bic" ? both(*l, *r) : base == "orr" || base == "orn" ? either(*l, *r)
          : base == "mvn" ? invert(*r) : differ(*l, *r);
      if (sets) {
        if (base == "and" || base == "bic") compare(Flags::armLogic, value, number(0, bits));
        else compare(base == "add" ? Flags::add : Flags::subtract, *l, *r);
      }
      return write(parts[0], value) ? finish() : Vec<Op>{};
    }
    if ((m == "lsl" || m == "lsr" || m == "asr" || m == "ror") && parts.size() == 3) {
      const auto value = same(1);
      std::optional<Exact> by;
      if (const auto n = imm(2)) by = *n >= 0 && *n < bits ? std::optional(number(U(*n), bits)) : std::nullopt;
      else if (const auto r = same(2)) by = both(*r, number(bits - 1, bits));
      if (!value || !by) return {};
      const auto out = m == "ror"
          ? either(shift(N::shr, *value, *by), shift(N::shl, *value, both(sub(number(0, bits), *by), number(bits - 1, bits))))
          : shift(m == "lsl" ? N::shl : m == "lsr" ? N::shr : N::sar, *value, *by);
      return write(parts[0], out) ? finish() : Vec<Op>{};
    }
    static const std::set<Str> fields = {"ubfiz", "sbfiz", "ubfx", "sbfx", "bfi", "bfxil"};
    if (fields.contains(m) && parts.size() == 4) {
      const auto value = same(1), old = same(0);
      const auto at = imm(2), width = imm(3);
      if (!value || !old || !at || !width || *at < 0 || *width < 1 || *at + *width > bits) return {};
      const unsigned lsb = *at, size = *width;
      const U mask = truncate(~U{0}, size);
      // Only BFI and BFXIL read the old destination.
      if (m != "bfi" && m != "bfxil") {
        from.args.clear();
        const auto source = *same(1);
        Exact out = m == "ubfiz" ? shift(N::shl, both(source, number(mask, bits)), lsb)
            : m == "ubfx" ? both(shift(N::shr, source, lsb), number(mask, bits))
            : shift(N::sar, shift(N::shl, source, m == "sbfx" ? bits - lsb - size : bits - size),
                    m == "sbfx" ? bits - size : bits - size - lsb);
        return write(parts[0], out) ? finish() : Vec<Op>{};
      }
      const unsigned to = m == "bfi" ? lsb : 0;
      const auto field = both(m == "bfi" ? *value : shift(N::shr, *value, lsb), number(mask, bits));
      const auto out = either(both(*old, number(~(mask << to), bits)), shift(N::shl, field, to));
      return write(parts[0], out) ? finish() : Vec<Op>{};
    }
    if (m == "extr" && parts.size() == 4) {
      const auto high = same(1), low = same(2);
      const auto by = imm(3);
      if (!high || !low || !by || *by < 0 || *by >= bits) return {};
      const auto out = *by ? either(shift(N::shr, *low, unsigned(*by)), shift(N::shl, *high, unsigned(bits - *by))) : *low;
      return write(parts[0], out) ? finish() : Vec<Op>{};
    }
    if ((m == "sxtb" || m == "sxth" || m == "sxtw" || m == "uxtb" || m == "uxth" || m == "uxtw") && parts.size() == 2) {
      const auto value = from.read(parts[1]);
      const unsigned width = m[3] == 'b' ? 8 : m[3] == 'h' ? 16 : 32;
      if (!value || width > bits) return {};
      const auto low = resize(*value, width);
      return write(parts[0], m[0] == 's' ? extend(low, bits) : resize(low, bits)) ? finish() : Vec<Op>{};
    }
    if (m == "cset" || m == "csetm") {
      const auto test = parts.size() == 2 ? when(parts[1]) : std::nullopt;
      if (!test) return {};
      const auto out = m == "cset" ? resize(*test, bits) : choose(*test, number(~U{0}, bits), number(0, bits));
      return write(parts[0], out) ? finish() : Vec<Op>{};
    }
    const bool one = m == "cinc" || m == "cinv" || m == "cneg";
    if (one || m == "csel" || m == "csinc" || m == "csinv" || m == "csneg") {
      if (parts.size() != (one ? 3u : 4u)) return {};
      const auto a = same(1), b = one ? a : same(2);
      if (!a || !b) return {};
      const auto test = when(parts.back());
      if (!test) return {};
      const auto changed = m.ends_with("inc") ? add(*b, number(1, bits)) : m == "csel" ? *b
          : m.ends_with("inv") ? invert(*b) : sub(number(0, bits), *b);
      return write(parts[0], one ? choose(*test, changed, *a) : choose(*test, *a, changed)) ? finish() : Vec<Op>{};
    }
    if ((m == "ccmp" || m == "ccmn") && parts.size() == 4) {
      const auto l = same(0), r = imm(1) ? std::optional(number(U(*imm(1)), bits)) : same(1);
      const auto other = imm(2);
      if (!l || !r || !other || *other < 0 || *other > 15) return {};
      if (!when(parts[3])) return {};
      op.flagsClobbered = true;
      op.flagValues = std::make_shared<FlagValues>();
      op.flagValues->value = compareFlags(m == "ccmp" ? Flags::subtract : Flags::add, *l, *r, true);
      op.flagValues->otherwise = unsigned(*other);
      return finish();
    }
    const bool withCarry = m == "adc" || m == "adcs" || m == "sbc" || m == "sbcs" || m == "ngc" || m == "ngcs";
    if (withCarry && i.size >= 2) {
      const bool unary = m.starts_with("ngc"), adds = m.starts_with("adc");
      if (parts.size() != (unary ? 2u : 3u)) return {};
      const auto l = unary ? std::optional(number(0, bits)) : same(1), r = same(unary ? 1 : 2);
      if (!l || !r) return {};
      const auto in = from.variable("carry");
      const auto out = adds ? add(add(*l, *r), resize(in, bits)) : sub(sub(*l, *r), resize(in, bits));
      if (m.ends_with("s")) {
        op.flagsClobbered = true;
        op.flagValues = std::make_shared<FlagValues>();
        op.flagValues->value = compareFlags(adds ? Flags::add : Flags::subtract, *l, *r, true, in);
      }
      if (!write(parts[0], out)) return {};
      auto step = finish();
      // SBC subtracts the inverse of the carry flag.
      Op first{i.va};
      first.code = "integer-carry";
      first.reason.clear();
      first.valueBits = 64;
      first.args = {"flags"};
      first.flagsNeeded = flagCarry;
      const auto carry = bit(Exact{N::input, 64, 0}, flagPlace(0, true));
      first.exact = {{"carry", first.code, first.args, 64,
                      std::make_shared<Exact>(resize(adds ? carry : isZero(both(Exact{N::input, 64, 0}, number(2, 64))), 64))}};
      return {first, step[0]};
    }
    return {};
  }
  // x86. The first operand is both a source and the destination.
  if (m == "cwde") {
    const auto value = from.read("ax");
    return value && write("eax", extend(*value, 32)) ? finish() : Vec<Op>{};
  }
  const unsigned bits = registerBits(0);
  if (!bits || bits > 64) return {};
  auto same = [&](size_t k) -> std::optional<Exact> {
    if (k >= parts.size()) return {};
    if (const auto n = imm(k)) return number(U(*n), bits);
    const auto value = from.read(parts[k]);
    return value && value->bits == bits ? value : std::nullopt;
  };
  if (m.starts_with("set") && parts.size() == 1 && bits == 8) {
    const auto test = when(m.substr(3));
    return test && write(parts[0], resize(*test, 8)) ? finish() : Vec<Op>{};
  }
  if (m == "mov" && parts.size() == 2) {
    const auto value = same(1);
    return value && write(parts[0], *value) ? finish() : Vec<Op>{};
  }
  if ((m == "movzx" || m == "movsx" || m == "movsxd") && parts.size() == 2) {
    const auto value = from.read(parts[1]);
    if (!value || value->bits > bits) return {};
    return write(parts[0], m == "movzx" ? resize(*value, bits) : extend(*value, bits)) ? finish() : Vec<Op>{};
  }
  if (m.starts_with("cmov") && parts.size() == 2) {
    const auto value = same(1), old = same(0);
    if (!value || !old) return {};
    const auto test = when(m.substr(4));
    return test && write(parts[0], choose(*test, *value, *old)) ? finish() : Vec<Op>{};
  }
  const auto l = same(0);
  if (!l || isNumber(*l)) return {};
  if (parts.size() == 1) {
    if (m == "not") return write(parts[0], invert(*l)) ? finish() : Vec<Op>{};
    if (m == "neg") {
      compare(Flags::subtract, number(0, bits), *l);
      return write(parts[0], sub(number(0, bits), *l)) ? finish() : Vec<Op>{};
    }
    if (m == "inc" || m == "dec") {
      compare(m == "inc" ? Flags::increment : Flags::decrement, *l, number(1, bits));
      return write(parts[0], m == "inc" ? add(*l, number(1, bits)) : sub(*l, number(1, bits))) ? finish() : Vec<Op>{};
    }
  }
  static const std::set<Str> shifts = {"shl", "sal", "shr", "sar", "rol", "ror"};
  if (shifts.contains(m) && parts.size() <= 2) {
    const U most = bits == 64 ? 63 : 31;
    const auto n = parts.size() == 1 ? std::optional<int64_t>(1) : imm(1);
    if (!n && parts[1] != "cl") return {};
    const Str code = m == "sar" ? "ashr" : m == "shr" ? "shr" : "shl";
    const auto count = n ? number(U(*n) & most, 64) : both(from.variable("rcx"), number(most, 64));
    if (m == "rol" || m == "ror") {
      const auto by = n ? number(count.value % bits, 64) : both(from.variable("rcx"), number(bits - 1, 64));
      const auto back = n ? number((bits - by.value) % bits, 64)
                          : both(sub(number(0, 64), from.variable("rcx")), number(bits - 1, 64));
      const auto out = isNumber(by, 0) ? *l : either(shift(m == "rol" ? N::shl : N::shr, *l, by),
                                                     shift(m == "rol" ? N::shr : N::shl, *l, back));
      if (!isNumber(count, 0)) {
        op.flagsClobbered = true;
        op.flagValues = std::make_shared<FlagValues>();
        op.flagValues->keeps = flagZero | flagSign;
        op.flagValues->value[0] = m == "rol" ? bit(out, 0) : top(out);
        if (isNumber(count, 1))
          op.flagValues->value[3] = m == "rol" ? top(differ(out, *l)) : top(differ(out, shift(N::shl, out, 1u)));
        if (!n) op.flagValues->unchangedIf = isZero(count);
      }
      return write(parts[0], out) ? finish() : Vec<Op>{};
    }
    // Counts can exceed the width of a narrow operand.
    const auto wide = code == "ashr" ? extend(*l, 64) : resize(*l, 64);
    const bool narrow = bits < 32;
    const auto value = narrow ? wide : *l;
    const auto out = resize(shift(code == "shl" ? N::shl : code == "shr" ? N::shr : N::sar, value, count), bits);
    if (!isNumber(count, 0)) {
      op.flagsClobbered = true;
      if (n)
        op.flagValues = std::make_shared<FlagValues>(shiftFlags(code, *l, out, count.value, {}));
      else {
        op.flagValues = std::make_shared<FlagValues>();
        auto &f = *op.flagValues;
        f.value[1] = isZero(out);
        f.value[2] = top(out);
        if (!narrow) {
          const auto at = code == "shl" ? sub(number(bits, 64), count) : sub(count, number(1, 64));
          f.value[0] = resize(both(shift(N::shr, *l, at), number(1, bits)), 1);
        }
        f.unchangedIf = isZero(count);
      }
    }
    return write(parts[0], out) ? finish() : Vec<Op>{};
  }
  if ((m == "shld" || m == "shrd") && parts.size() == 3 && bits >= 32) {
    const auto r = same(1);
    const auto n = imm(2);
    if (!r || isNumber(*r) || (!n && parts[2] != "cl")) return {};
    const auto count = n ? number(U(*n) & (bits - 1), 64) : both(from.variable("rcx"), number(bits - 1, 64));
    if (isNumber(count, 0)) return write(parts[0], *l) ? finish() : Vec<Op>{};
    const bool left = m == "shld";
    const auto back = n ? number(bits - count.value, 64) : sub(number(bits, 64), count);
    const auto moved = either(shift(left ? N::shl : N::shr, *l, count), shift(left ? N::shr : N::shl, *r, back));
    const auto out = n ? moved : choose(isZero(count), *l, moved);
    op.flagsClobbered = true;
    op.flagValues = std::make_shared<FlagValues>();
    op.flagValues->value[0] = resize(both(shift(N::shr, *l, left ? back : n ? number(count.value - 1, 64)
                                                                          : sub(count, number(1, 64))), number(1, bits)), 1);
    op.flagValues->value[1] = isZero(out);
    op.flagValues->value[2] = top(out);
    if (!n) op.flagValues->unchangedIf = isZero(count);
    return write(parts[0], out) ? finish() : Vec<Op>{};
  }
  if (parts.size() != 2) return {};
  const auto r = same(1);
  if (!r) return {};
  if ((m == "bt" || m == "bts" || m == "btr" || m == "btc") && bits > 8) {
    const auto at = both(*r, number(bits - 1, bits));
    const auto mask = shift(N::shl, number(1, bits), at);
    op.flagsClobbered = true;
    op.flagValues = std::make_shared<FlagValues>();
    op.flagValues->value[0] = resize(both(shift(N::shr, *l, at), number(1, bits)), 1);
    op.flagValues->keeps = flagZero; // sign and overflow are undefined
    if (m == "bt") return finish();
    const auto out = m == "bts" ? either(*l, mask) : m == "btr" ? both(*l, invert(mask)) : differ(*l, mask);
    return write(parts[0], out) ? finish() : Vec<Op>{};
  }
  if (m == "cmp" || m == "test") {
    if (m == "cmp") compare(Flags::subtract, *l, *r);
    else compare(Flags::x86Logic, parts[0] == parts[1] ? *l : both(*l, *r), number(0, bits));
    return finish();
  }
  if (m == "adc" || m == "sbb") {
    if (i.size < 2) return {};
    const bool adds = m == "adc", self = parts[0] == parts[1] && !adds;
    // SBB of a register with itself does not depend on the register.
    if (self) from.args.clear();
    const auto in = from.variable("carry");
    const auto a = self ? number(0, bits) : *l, b = self ? number(0, bits) : *r;
    op.flagsClobbered = true;
    op.flagValues = std::make_shared<FlagValues>();
    op.flagValues->value = compareFlags(adds ? Flags::add : Flags::subtract, a, b, false, in);
    const auto low = resize(in, bits);
    if (!write(parts[0], adds ? add(add(a, b), low) : sub(sub(a, b), low))) return {};
    auto step = finish();
    Op first{i.va};
    first.code = "integer-carry";
    first.reason.clear();
    first.valueBits = 64;
    first.args = {"flags"};
    first.flagsNeeded = flagCarry;
    first.exact = {{"carry", first.code, first.args, 64,
                    std::make_shared<Exact>(both(Exact{N::input, 64, 0}, number(1, 64)))}};
    return {first, step[0]};
  }
  if (m == "add" || m == "sub") {
    compare(m == "add" ? Flags::add : Flags::subtract, *l, *r);
    return write(parts[0], m == "add" ? add(*l, *r) : sub(*l, *r)) ? finish() : Vec<Op>{};
  }
  if (m == "and" || m == "or" || m == "xor") {
    const auto out = m == "and" ? both(*l, *r) : m == "or" ? either(*l, *r)
        : parts[0] == parts[1] ? number(0, bits) : differ(*l, *r);
    compare(Flags::x86Logic, out, number(0, bits));
    return write(parts[0], out) ? finish() : Vec<Op>{};
  }
  return {};
}
} // namespace ghost::scalar
