#pragma once
#include "Lift.hpp"
#include <sstream>

namespace ghost {
// Recover a single basic-block byte loop. Keep the register names at the
// boundary so the preheader, exit values and each instruction stay visible.
inline std::optional<Vec<Lifted>> byteLoop(std::span<const Ins> block, bool arm) {
  if (block.size() < 4 || block.size() > 12) return {};
  const auto &back = block.back();
  if (!back.direct || back.target != block.front().va ||
      back.mnemonic != (arm ? "b.ne" : "jne")) return {};
  auto parts = [](const Str &operands) {
    std::istringstream input(operands);
    Vec<Str> result;
    for (Str arg; std::getline(input, arg, ',');)
      result.push_back(arg.substr(arg.find_first_not_of(' ')));
    return result;
  };
  auto general = [arm](const Str &r) {
    if (r.empty()) return false;
    if (arm) return (r[0] == 'w' || r[0] == 'x') && r.size() > 1 &&
      r.find_first_not_of("0123456789", 1) == Str::npos;
    static const std::set<Str> regs = {"rax","rbx","rcx","rdx","rsi","rdi",
      "eax","ebx","ecx","edx","esi","edi","r8","r9","r10","r11",
      "r12","r13","r14","r15","r8d","r9d","r10d","r11d","r12d","r13d","r14d","r15d"};
    return regs.contains(r);
  };
  Frame frame;
  Vec<Lifted> rows;
  Str condition;
  bool memory = false;
  for (size_t n = 0; n + 1 < block.size(); ++n) {
    const auto &i = block[n];
    if (i.needsRelocation || i.flow != "next") return {};
    if (i.byteAccess) {
      memory = true;
      rows.push_back(lift(i, arm, frame));
      continue;
    }
    const auto args = parts(i.operands);
    const bool last = n + 2 == block.size();
    Str text;
    if (arm && last && i.mnemonic == "subs" && args.size() == 3 &&
        general(args[0]) && args[0] == args[1] && args[2] == "#1") {
      text = args[0] + " -= 1;";
      condition = args[0] + " != 0";
    } else if (!arm && last && i.mnemonic == "cmp" && args.size() == 2 &&
               general(args[0]) && general(args[1])) {
      condition = args[0] + " != " + args[1];
      text = "/* loop comparison */";
    } else if (!arm && i.mnemonic == "inc" && args.size() == 1 && general(args[0])) {
      text = "++" + args[0] + ";";
    } else if (i.mnemonic == "add" && args.size() == (arm ? 3 : 2) &&
               std::all_of(args.begin(), args.end(), general)) {
      text = args[0] + " = " + (arm ? args[1] : args[0]) + " + " + args.back() + ";";
    } else return {};
    rows.push_back({"buffer.loop.step", text});
  }
  if (!memory || condition.empty() || back.needsRelocation) return {};
  rows.front().text = "do { " + rows.front().text;
  rows.push_back({"buffer.loop.backedge", "} while (" + condition + ");"});
  return rows;
}
}
