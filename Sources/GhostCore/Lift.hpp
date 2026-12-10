#pragma once
#include "Model.hpp"
#include <optional>
namespace ghost {
struct Lifted {
  Str ir, text;
};
struct Frame {
  std::map<Str, Str> values;
  void enter(const Image &m) {
    values.clear();
    Vec<Str> regs;
    if (m.arch == "arm64" && m.format == "Mach-O 64")
      regs = {"w0", "w1", "w2", "w3", "w4", "w5", "w6", "w7"};
    if (m.arch == "x86_64" && m.format.starts_with("PE"))
      regs = {"ecx", "edx", "r8d", "r9d"};
    if (m.arch == "x86_64" && (m.format == "ELF64" || m.format == "Mach-O 64"))
      regs = {"edi", "esi", "edx", "ecx", "r8d", "r9d"};
    for (size_t i = 0; i < regs.size(); i++)
      values[regs[i]] = "arg" + std::to_string(i) + "_u32";
  }
  Str get(Str operand) const {
    if (auto it = values.find(operand); it != values.end())
      return it->second;
    if (operand.starts_with("#"))
      operand.erase(0, 1);
    if (operand.empty() ||
        !isdigit(static_cast<unsigned char>(operand.front())))
      return {};
    char *end;
    auto n = strtoull(operand.c_str(), &end, 0);
    return !*end && n <= UINT32_MAX ? std::to_string(n) : "";
  }
};
inline Lifted lift(const Ins &i, bool arm, Frame &state) {
  Str result = arm ? "w0" : "eax";
  if (i.byteAccess) {
    const auto &a = *i.byteAccess;
    Str offset = a.index;
    if (offset.empty()) offset = std::to_string(a.displacement);
    else if (a.displacement) offset += " + (" + std::to_string(a.displacement) + ")";
    Str element = "((uint8_t *)" + a.base + ")[" + offset + "]";
    Str text;
    if (a.store) text = element + " = (uint8_t)" + (a.value == "wzr" ? "0" : a.value) + ";";
    else if (a.value == "wzr") text = "(void)" + element + ";";
    else text = a.value + " = " + element + ";";
    if (a.postIncrement) text += " " + a.base + " += " + std::to_string(a.postIncrement) + ";";
    state.values.clear();
    return {a.store ? "buffer.store.u8" : "buffer.load.u8", text};
  }
  if (i.mnemonic == "nop")
    return {"nop", "/* nop */"};
  if (i.mnemonic == "ret" && i.operands.empty()) {
    auto value = state.get(result);
    return value.empty()
               ? Lifted{"return.unknown", "return /* unresolved result */;"}
               : Lifted{"return.u32",
                        "return " + value + "; /* low 32 bits */"};
  }
  Vec<Str> args;
  size_t begin = 0;
  while (begin < i.operands.size()) {
    auto end = i.operands.find(", ", begin);
    args.push_back(i.operands.substr(begin, end - begin));
    if (end == Str::npos)
      break;
    begin = end + 2;
  }
  if (args.size() == 2 && args[0] == result && i.mnemonic == "mov") {
    auto value = state.get(args[1]);
    if (!value.empty()) {
      state.values[result] = value;
      return {"write.u32", "result32 = " + value + ";"};
    }
  }
  if (arm && args.size() == 3 && args[0] == result &&
      (i.mnemonic == "add" || i.mnemonic == "sub")) {
    auto lhs = state.get(args[1]), rhs = state.get(args[2]);
    if (!lhs.empty() && !rhs.empty() && lhs.size() + rhs.size() < 256) {
      Str value;
      if (isdigit(lhs[0]) && isdigit(rhs[0])) {
        uint32_t x = std::stoul(lhs), y = std::stoul(rhs);
        value = std::to_string(i.mnemonic == "add" ? x + y : x - y);
      } else
        value = "(uint32_t)(" + lhs + (i.mnemonic == "add" ? " + " : " - ") +
                rhs + ")";
      state.values[result] = value;
      return {"arithmetic.u32", "result32 = " + value + ";"};
    }
  }
  state.values.clear();
  if (i.flow == "conditional" && i.direct)
    return {"branch.conditional", "if (/* unresolved predicate: " + i.mnemonic +
                                      " */) goto address_" +
                                      std::to_string(i.target) + ";"};
  return {"opaque", "/* unsupported: " + i.mnemonic + " " + i.operands + " */"};
}
// Independent fixed-encoding subset. No speculative length on misses.
struct Experimental {
  Str text;
  unsigned length;
};
inline Experimental experimentalX86(std::span<const uint8_t> bytes) {
  if (bytes.empty())
    return {"unsupported", 0};
  switch (bytes[0]) {
  case 0x90:
    return {"nop", 1};
  case 0xc3:
    return {"ret", 1};
  case 0x55:
    return {"push rbp", 1};
  case 0x5d:
    return {"pop rbp", 1};
  case 0x48:
    if (bytes.size() >= 3 && bytes[1] == 0x89 && bytes[2] == 0xe5)
      return {"mov rbp, rsp", 3};
    break;
  }
  return {"unsupported", 0};
}
} // namespace ghost
