#pragma once
#include "Model.hpp"
#include <algorithm>
namespace ghost::besteffort {
// Architectural register effects for instructions outside the integer model.
// Capstone's access lists are wrong for some instructions without being empty
// (svc lists only lr, vgatherdps omits its mask), so a list is used only for
// the mnemonics below. tests/best_effort.py checks each one against
// hand-written expectations. Everything else clobbers every register.
inline const std::set<Str> armChecked = {
    "adc", "adcs", "add", "adds", "adr", "adrp", "and", "ands", "asr", "bfi",
    "bfxil", "bic", "bics", "ccmn", "ccmp", "cinc", "cinv", "clz", "cls",
    "cmn", "cmp", "cneg", "csel", "cset", "csetm", "csinc", "csinv", "csneg",
    "eon", "eor", "extr", "fabs", "fadd", "fccmp", "fcmp", "fcsel", "fcvt",
    "fcvtzs", "fcvtzu", "fdiv", "fmadd", "fmax", "fmin", "fmov", "fmsub",
    "fmul", "fneg", "fsqrt", "fsub", "ldp", "ldpsw", "ldr", "ldrb", "ldrh",
    "ldrsb", "ldrsh", "ldrsw", "ldur", "ldurb", "ldurh", "ldursb", "ldursh",
    "ldursw", "lsl", "lsr", "madd", "mneg", "mov", "movk", "msub", "mul", "mvn", "neg", "negs", "nop", "orn", "orr", "rbit", "rev",
    "rev16", "rev32", "ror", "sbc", "sbcs", "sbfiz", "sbfx", "scvtf", "sdiv",
    "smaddl", "smsubl", "smulh", "smull", "stp", "str", "strb", "strh",
    "stur", "sturb", "sturh", "sub", "subs", "sxtb", "sxth", "sxtw", "tst",
    "ubfiz", "ubfx", "ucvtf", "udiv", "umaddl", "umsubl", "umulh", "umull",
    "uxtb", "uxth"};
inline const std::set<Str> x86Checked = {
    "adc", "add", "addsd", "addss", "and", "andpd", "andps", "bsf", "bsr",
    "bswap", "bt", "cdq", "cdqe", "cmp", "comisd", "comiss", "cqo",
    "cvtsd2ss", "cvtsi2sd", "cvtsi2ss", "cvtss2sd", "cvttsd2si", "cvttss2si",
    "cwde", "dec", "div", "divsd", "divss", "endbr64", "idiv", "imul", "inc",
    "lea", "leave", "mov", "movabs", "movapd", "movaps", "movd", "movdqa",
    "movdqu", "movq", "movsd", "movss", "movsx", "movsxd", "movupd", "movups",
    "movzx", "mul", "mulsd", "mulss", "neg", "nop", "not", "or", "orps", "pop",
    "push", "pxor", "rol", "ror", "sar", "sbb", "shl", "shld", "shr", "shrd",
    "sqrtsd", "sqrtss", "sub", "subsd", "subss", "test", "ucomisd", "ucomiss",
    "xchg", "xor", "xorpd", "xorps",
    "cmova", "cmovae", "cmovb", "cmovbe", "cmove", "cmovg", "cmovge", "cmovl",
    "cmovle", "cmovne", "cmovno", "cmovnp", "cmovns", "cmovo", "cmovp",
    "cmovs", "seta", "setae", "setb", "setbe", "sete", "setg", "setge", "setl",
    "setle", "setne", "setno", "setnp", "setns", "seto", "setp", "sets"};
struct Carrier {
  enum Kind { value, ignored, unknown } kind = unknown;
  Str name;
  bool partial = false; // An 8- or 16-bit write keeps the other bits.
};
inline Carrier carrier(const Str &r, bool arm) {
  auto numbered = [](const Str &text, size_t from, unsigned limit) {
    if (from >= text.size() || text.size() - from > 2 ||
        !std::all_of(text.begin() + from, text.end(),
                     [](char c) { return c >= '0' && c <= '9'; }))
      return false;
    return std::stoul(text.substr(from)) < limit;
  };
  if (arm) {
    if (r == "fp") return {Carrier::value, "x29"};
    if (r == "lr") return {Carrier::value, "x30"};
    if (r == "sp" || r == "wsp") return {Carrier::value, "sp"};
    if (r == "nzcv") return {Carrier::value, "flags"};
    if (r == "xzr" || r == "wzr") return {Carrier::ignored};
    if ((r[0] == 'x' || r[0] == 'w') && numbered(r, 1, 31))
      return {Carrier::value, "x" + r.substr(1)};
    if (Str("bhsdqv").contains(r[0]) && numbered(r, 1, 32))
      return {Carrier::value, "v" + r.substr(1)};
    return {};
  }
  if (r == "rflags" || r == "eflags") return {Carrier::value, "flags"};
  if (r == "rip" || r == "eip") return {Carrier::ignored};
  static const std::map<Str, std::pair<Str, bool>> names = [] {
    std::map<Str, std::pair<Str, bool>> m;
    for (Str s : {"a", "b", "c", "d"}) {
      const Str full = "r" + s + "x";
      m[full] = m["e" + s + "x"] = {full, false};
      m[s + "x"] = m[s + "l"] = m[s + "h"] = {full, true};
    }
    for (Str s : {"si", "di", "bp", "sp"}) {
      const Str full = "r" + s;
      m[full] = m["e" + s] = {full, false};
      m[s] = m[s + "l"] = {full, true};
    }
    for (int n = 8; n < 16; n++) {
      const Str full = "r" + std::to_string(n);
      m[full] = m[full + "d"] = {full, false};
      m[full + "w"] = m[full + "b"] = {full, true};
    }
    return m;
  }();
  if (auto it = names.find(r); it != names.end())
    return {Carrier::value, it->second.first, it->second.second};
  if (r.size() > 3 && r.substr(1, 2) == "mm" &&
      Str("xyz").contains(r[0]) && numbered(r, 3, 32))
    return {Carrier::value, "xmm" + r.substr(3)};
  return {};
}
struct RegisterEffects {
  bool known = false; // false: every register may be read and written
  Vec<Str> reads, writes;
};
inline RegisterEffects registerEffects(const Ins &i, bool arm) {
  if (!(arm ? armChecked : x86Checked).contains(i.mnemonic))
    return {};
  RegisterEffects out;
  auto add = [](Vec<Str> &list, const Str &name) {
    if (std::find(list.begin(), list.end(), name) == list.end())
      list.push_back(name);
  };
  for (const auto &r : i.reads) {
    const auto c = carrier(r, arm);
    if (c.kind == Carrier::unknown) return {};
    if (c.kind == Carrier::value) add(out.reads, c.name);
  }
  // The decoder omits the old destination of instructions that can keep all
  // or part of it.
  static const std::set<Str> merging = {"bsf", "bsr", "cvtsd2ss", "cvtsi2sd",
      "cvtsi2ss", "cvtss2sd", "sqrtsd", "sqrtss"};
  const bool keeps = !arm && (i.mnemonic.starts_with("cmov") || merging.contains(i.mnemonic));
  for (const auto &r : i.writes) {
    const auto c = carrier(r, arm);
    if (c.kind == Carrier::unknown) return {};
    if (c.kind == Carrier::ignored) continue;
    add(out.writes, c.name);
    if (c.partial || (keeps && c.name != "flags")) add(out.reads, c.name);
  }
  // A checked instruction with an implausible list is still not trusted.
  const Str first = i.operands.substr(0, i.operands.find(','));
  const bool noResult = i.mnemonic == "nop" || i.mnemonic == "endbr64" ||
                        (arm ? i.mnemonic.starts_with("st")
                             : first.find('[') != Str::npos);
  if (out.writes.empty() && !noResult)
    return {};
  if (arm && !noResult) {
    const auto dest = carrier(first, true);
    const bool compares = i.mnemonic.find("cm") != Str::npos || i.mnemonic == "tst";
    if (!compares && dest.kind == Carrier::value &&
        std::find(out.writes.begin(), out.writes.end(), dest.name) == out.writes.end())
      return {};
  }
  out.known = true;
  return out;
}
} // namespace ghost::besteffort
