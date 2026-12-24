#pragma once
#include "ScalarIR.hpp"
// Multiplication with a high half or an accumulator, and division. Only the
// best-effort pass uses these operations. The text is C with uint128_t and
// int128_t for the 128-bit types.
namespace ghost::scalar {
inline bool wideArithmetic(const Str &code) {
  static const std::set<Str> known = {
      "umulh", "smulh", "umull", "smull", "madd", "msub", "smaddl", "smsubl", "overflow.u", "overflow.s",
      "udiv.q", "udiv.r", "sdiv.q", "sdiv.r", "udiv", "sdiv"};
  return known.contains(code);
}
// Constant operands. No value when a division would fault.
inline std::optional<U> foldWide(const Str &code, const Vec<U> &a, unsigned bits) {
  using Wide = unsigned __int128;
  using Signed = __int128;
  auto low = [](U v) { return U(uint32_t(v)); };
  auto sign32 = [](U v) { return U(int64_t(int32_t(v))); };
  auto extend = [&](U v) { return bits == 64 ? int64_t(v) : int64_t(int32_t(v)); };
  if (code == "madd") return a[2] + a[0] * a[1];
  if (code == "msub") return a[2] - a[0] * a[1];
  if (code == "umull") return low(a[0]) * low(a[1]);
  if (code == "smull") return sign32(a[0]) * sign32(a[1]);
  if (code == "smaddl") return a[2] + sign32(a[0]) * sign32(a[1]);
  if (code == "smsubl") return a[2] - sign32(a[0]) * sign32(a[1]);
  if (code == "umulh" || code == "overflow.u") {
    const U high = U(Wide(truncate(a[0], bits)) * truncate(a[1], bits) >> bits);
    return code == "umulh" ? high : high != 0;
  }
  if (code == "smulh" || code == "overflow.s") {
    const Signed product = Signed(extend(a[0])) * extend(a[1]);
    return code == "smulh" ? U(product >> bits) : product != extend(U(product));
  }
  if (code == "udiv" || code == "sdiv") { // A64: zero gives zero, no fault
    const U n = truncate(a[0], bits), d = truncate(a[1], bits);
    if (!d) return 0;
    if (code == "udiv") return n / d;
    return d == truncate(~U{0}, bits) ? U{0} - n : U(extend(n) / extend(d));
  }
  const U high = truncate(a[0], bits), rest = truncate(a[1], bits), by = truncate(a[2], bits);
  const Wide dividend = Wide(high) << bits | rest;
  if (code.starts_with("udiv.")) {
    if (high >= by) return {};
    return U(code == "udiv.q" ? dividend / by : dividend % by);
  }
  const Signed n = bits == 64 ? Signed(dividend) : Signed(int64_t(U(dividend))), d = extend(by);
  const Signed least = bits == 64 ? Signed(Wide(1) << 127) : Signed(INT64_MIN);
  if (!d || (d == -1 && n == least) || n / d != extend(U(n / d))) return {};
  return U(code == "sdiv.q" ? n / d : n % d);
}
// What is known about the high half of a dividend.
enum class Dividend { any, zero, sign };
struct WideText {
  unsigned bits;
  Vec<Str> args;
  Str value(size_t i) const { return cValue(args[i], bits); }
  Str as(const Str &type, size_t i) const { return "(" + type + ")" + value(i); }
  Str number(size_t i) const { return immediate(args[i]) || bits == 64 ? value(i) : as("uint32_t", i); }
  Str low() const { return bits == 64 ? "uint64_t" : "uint32_t"; }
  Str half() const { return bits == 64 ? "int64_t" : "int32_t"; }
  Str wide(bool isSigned) const {
    return Str(isSigned ? "int" : "uint") + (bits == 64 ? "128_t" : "64_t");
  }
  Str product(bool isSigned) const {
    return isSigned ? "(" + wide(true) + ")" + as(half(), 0) + " * " + as(half(), 1)
                    : "(" + wide(false) + ")" + number(0) + " * " + number(1);
  }
  Str dividend(bool isSigned, Dividend high) const {
    if (high == Dividend::sign) return as(half(), 1);
    if (high == Dividend::zero && !isSigned) return number(1);
    const Str joined = "((" + wide(false) + ")" + number(0) + " << " + std::to_string(bits) + " | " + number(1) + ")";
    return isSigned ? "(" + wide(true) + ")" + joined : joined;
  }
  Str text(const Str &code, Dividend high) const {
    const Str shift = " >> " + std::to_string(bits);
    if (code == "umulh" || code == "smulh")
      return "(" + low() + ")(" + product(code == "smulh") + shift + ")";
    if (code == "overflow.u") return product(false) + shift + " != 0";
    if (code == "overflow.s")
      return product(true) + " != (" + half() + ")(" + number(0) + " * " + number(1) + ")";
    if (code == "udiv")
      return number(1) + " == 0 ? 0 : " + number(0) + " / " + number(1);
    if (code == "sdiv") // The least value divided by -1 is itself.
      return number(1) + " == 0 ? 0 : " + number(1) + " == " + cLiteral(truncate(~U{0}, bits), bits) + " ? 0 - " +
             number(0) + " : (" + low() + ")(" + as(half(), 0) + " / " + as(half(), 1) + ")";
    if (code == "madd" || code == "msub") {
      const Str times = number(0) + " * " + number(1);
      if (args[2] == "#0") return (code == "madd" ? "" : bits == 64 ? "0ull - " : "0u - ") + times;
      return number(2) + (code == "madd" ? " + " : " - ") + times;
    }
    if (code.ends_with("ll") || code.ends_with("l")) {
      const bool isSigned = code[0] == 's';
      const Str type = isSigned ? "int32_t" : "uint32_t", large = isSigned ? "(int64_t)" : "(uint64_t)";
      const Str times = "(uint64_t)(" + large + "(" + type + ")" + cValue(args[0], 64) + " * (" + type + ")" +
                        cValue(args[1], 64) + ")";
      if (code.ends_with("ull")) return times;
      return args[2] == "#0" ? "0ull - " + times
                             : cValue(args[2], 64) + (code == "smaddl" ? " + " : " - ") + times;
    }
    const bool isSigned = code[0] == 's';
    return "(" + low() + ")(" + dividend(isSigned, high) + (code.ends_with("q") ? " / " : " % ") +
           (isSigned ? as(half(), 2) : number(2)) + ")";
  }
  // When the instruction raises a divide error instead of giving a result.
  Str fault(bool isSigned, Dividend high) const {
    if (!isSigned)
      return high == Dividend::zero ? number(2) + " == 0" : number(0) + " >= " + number(2);
    const Str zero = number(2) + " == 0", minusOne = number(2) + " == " + cLiteral(truncate(~U{0}, bits), bits),
              least = cLiteral(signBit(bits), bits);
    if (high == Dividend::sign)
      return zero + " || (" + minusOne + " && " + number(1) + " == " + least + ")";
    const Str quotient = dividend(true, high) + " / " + as(half(), 2);
    return zero + " || (" + minusOne + " && " + number(0) + " == " + least + " && " + number(1) + " == 0) || " +
           quotient + " != (" + half() + ")(" + quotient + ")";
  }
};
// The instruction as one or two steps. Every effect of a step reads the state
// before the step, and the printed order never reads a register that an earlier
// line of the same step wrote. `memory` names the width of a loaded operand,
// which is then called "mem". Empty when the instruction is outside this model.
inline Vec<Op> wideSteps(const Ins &i, bool arm, const Vec<Str> &parts, unsigned memory) {
  if (i.needsRelocation) return {};
  auto bitsOf = [&](const Str &r) { return r == "mem" ? memory : besteffort::registerBits(r, arm); };
  auto read = [&](const Str &r) -> Str {
    if (r == "mem") return r;
    if (arm && (r == "xzr" || r == "wzr")) return "#0";
    const auto c = besteffort::carrier(r, arm);
    return c.kind == besteffort::Carrier::value && c.name != "flags" && c.name != "sp" ? c.name : Str{};
  };
  auto step = [&](Str code, unsigned bits, Vec<Str> args, Vec<Effect> effects) {
    Op op{i.va};
    op.code = std::move(code);
    op.reason.clear();
    op.valueBits = bits;
    op.args = std::move(args);
    op.exact = std::move(effects);
    return op;
  };
  const auto &m = i.mnemonic;
  if (arm) {
    static const std::map<Str, std::pair<Str, bool>> forms = {
        // code, whether the third operand is the accumulator
        {"umulh", {"umulh", false}}, {"smulh", {"smulh", false}}, {"udiv", {"udiv", false}},
        {"sdiv", {"sdiv", false}},   {"umull", {"umull", false}},
        {"smull", {"smull", false}}, {"madd", {"madd", true}},    {"msub", {"msub", true}},
        {"mneg", {"msub", false}},   {"smaddl", {"smaddl", true}}, {"smsubl", {"smsubl", true}},
        {"smnegl", {"smsubl", false}}, {"umnegl", {"umsubl", false}}};
    const auto form = forms.find(m);
    if (form == forms.end() || parts.size() != (form->second.second ? 4u : 3u)) return {};
    const Str dest = read(parts[0]);
    const unsigned bits = bitsOf(parts[0]);
    const bool isLong = m.ends_with("l") && m != "mul";
    const unsigned source = isLong ? 32 : bits;
    if (dest.empty() || immediate(dest) || dest == "x30" || (bits != 32 && bits != 64) || (isLong && bits != 64))
      return {};
    Vec<Str> args;
    for (size_t k = 1; k < parts.size(); k++) {
      args.push_back(read(parts[k]));
      const unsigned want = k == 3 ? bits : source;
      const bool zero = parts[k] == "xzr" || parts[k] == "wzr";
      if (args.back().empty() || (zero ? parts[k] != (want == 64 ? "xzr" : "wzr") : bitsOf(parts[k]) != want))
        return {};
    }
    const Str code = form->second.first;
    if (args.size() == 2 && (code == "msub" || code == "smsubl" || code == "umsubl"))
      args.push_back("#0");
    return {step(code, bits, args, {{dest, code, args, bits}})};
  }
  if (m == "cdq" || m == "cqo" || m == "cdqe") {
    if (m == "cdqe") return {step(m, 64, {"rax"}, {{"rax", "sxtw", {"rax"}, 64}})};
    const unsigned bits = m == "cdq" ? 32 : 64;
    return {step(m, bits, {"rax"}, {{"rdx", "ashr", {"rax", "#" + std::to_string(bits - 1)}, bits}})};
  }
  const bool isSigned = m[0] == 'i', multiply = m == "mul" || m == "imul";
  if ((!multiply && m != "div" && m != "idiv") || parts.empty() || parts.size() > 3) return {};
  const unsigned bits = bitsOf(parts[0]);
  if (bits != 32 && bits != 64) return {};
  if (parts.size() > 1) {
    if (m != "imul") return {};
    const Str dest = read(parts[0]);
    Vec<Str> args = {parts.size() == 2 ? dest : read(parts[1])};
    if (parts.size() == 2) {
      args.push_back(read(parts[1]));
      if (bitsOf(parts[1]) != bits) return {};
    } else {
      const auto number = besteffort::integerText(parts[2]);
      if (!number || bitsOf(parts[1]) != bits) return {};
      args.push_back("#" + std::to_string(truncate(U(*number), bits)));
    }
    if (dest.empty() || dest == "mem" || dest == "rsp" || args[0].empty() || args[1].empty()) return {};
    auto op = step("imul", bits, args, {{"cmp_l", "overflow.s", args, bits}, {"cmp_r", "copy", {"#0"}, bits},
                                         {dest, "mul", args, bits}});
    op.flagOutput = Flags::multiply;
    op.flagsClobbered = true;
    return {op};
  }
  const Str by = read(parts[0]);
  if (by.empty()) return {};
  if (multiply) {
    const Vec<Str> args = {"rax", by};
    const Str sign = isSigned ? "s" : "u", high = sign + "mulh";
    const bool swap = by == "rdx"; // the second factor would be overwritten first
    Vec<Effect> effects = {{"cmp_l", "overflow." + sign, args, bits}, {"cmp_r", "copy", {"#0"}, bits},
                           {swap ? "high" : "rdx", high, args, bits}};
    const Effect low = {"rax", "mul", args, bits};
    if (!swap) effects.push_back(low);
    auto op = step(m, bits, args, effects);
    op.flagOutput = Flags::multiply;
    op.flagsClobbered = true;
    if (!swap) return {op};
    return {op, step("copy", bits, {"rax", by, "high"}, {low, {"rdx", "copy", {"high"}, bits}})};
  }
  const Vec<Str> args = {"rdx", "rax", by};
  const Str kind = isSigned ? "sdiv" : "udiv";
  auto op = step(m, bits, args, {{"remainder", kind + ".r", args, bits}, {"rax", kind + ".q", args, bits}});
  op.flagsClobbered = true; // every flag is undefined after a division
  op.observed = true;       // it can fault even if no result is read
  return {op, step("copy", bits, {"remainder"}, {{"rdx", "copy", {"remainder"}, bits}})};
}
} // namespace ghost::scalar
