#pragma once
#include "Model.hpp"
// FEAT_PAuth_LR (Armv9.5-A), which Capstone 5.0.6 does not decode. Encodings
// and effects are from Arm's A64 instruction set, 2026-03, and agree with
// LLVM's AArch64InstrInfo.td (class SignAuth*) and armv9.5a-pauthlr.txt.
namespace ghost::pauthlr {
inline Str hexText(U n) {
  Str text;
  do text.insert(text.begin(), "0123456789abcdef"[n & 15]); while (n >>= 4);
  return "0x" + text;
}
// Fills mnemonic, operands, flow and register lists. False for other words.
inline bool decode(uint32_t word, Ins &row) {
  struct Fixed { uint32_t word; const char *name; bool link; };
  static constexpr Fixed fixed[] = {
      {0xdac1a3fe, "paciasppc", true},    {0xdac1a7fe, "pacibsppc", true},
      {0xdac183fe, "pacnbiasppc", true},  {0xdac187fe, "pacnbibsppc", true},
      {0xdac18bfe, "pacia171615", false}, {0xdac18ffe, "pacib171615", false},
      {0xdac1bbfe, "autia171615", false}, {0xdac1bffe, "autib171615", false}};
  auto set = [&](const char *name, Str operands, const char *flow, Vec<Str> reads, Vec<Str> writes) {
    row.mnemonic = name;
    row.operands = std::move(operands);
    row.flow = flow;
    row.reads = std::move(reads);
    row.writes = std::move(writes);
    return true;
  };
  for (const auto &f : fixed)
    if (f.word == word)
      return f.link ? set(f.name, "", "next", {"lr", "sp"}, {"lr"})
                    : set(f.name, "", "next", {"x17", "x16", "x15"}, {"x17"});
  // The label is this address minus the unsigned imm16 times four.
  const Str label = "#" + hexText(row.va - U(word >> 5 & 0xffff) * 4);
  switch (word & 0xffe0001f) {
  case 0xf380001f: return set("autiasppc", label, "next", {"lr", "sp"}, {"lr"});
  case 0xf3a0001f: return set("autibsppc", label, "next", {"lr", "sp"}, {"lr"});
  // The authenticated address is not written back to LR.
  case 0x5500001f: return set("retaasppc", label, "return", {"lr", "sp"}, {});
  case 0x5520001f: return set("retabsppc", label, "return", {"lr", "sp"}, {});
  }
  auto registerForm = [&](const char *name, unsigned r, const char *flow, bool write) {
    const Str text = r == 31 ? "xzr" : r == 30 ? "lr" : r == 29 ? "fp" : "x" + std::to_string(r);
    Vec<Str> reads = {"lr", "sp"};
    if (r < 30) reads.push_back(text);
    return set(name, r == 30 ? "x30" : r == 29 ? "x29" : text, flow, reads, write ? Vec<Str>{"lr"} : Vec<Str>{});
  };
  const unsigned rn = word >> 5 & 31, rm = word & 31;
  if ((word & 0xfffffc1f) == 0xdac1901e) return registerForm("autiasppcr", rn, "next", true);
  if ((word & 0xfffffc1f) == 0xdac1941e) return registerForm("autibsppcr", rn, "next", true);
  // Register 31 is a different instruction: RETAA and RETAB.
  if (rm != 31 && (word & 0xffffffe0) == 0xd65f0be0) return registerForm("retaasppcr", rm, "return", false);
  if (rm != 31 && (word & 0xffffffe0) == 0xd65f0fe0) return registerForm("retabsppcr", rm, "return", false);
  return false;
}
inline bool returns(const Str &m) {
  return m == "retaasppc" || m == "retabsppc" || m == "retaasppcr" || m == "retabsppcr";
}
// PACM makes the next instruction use a second modifier if the system enables
// it: X16 for the SP forms and returns, X15 for the 1716 forms. A signing SP
// form then uses its own address.
inline const char *modifierAfterPACM(const Str &m) {
  if (m == "autiasp" || m == "autibsp" || m == "retaa" || m == "retab") return "x16";
  if (m == "pacia1716" || m == "pacib1716" || m == "autia1716" || m == "autib1716") return "x15";
  return nullptr;
}
} // namespace ghost::pauthlr
