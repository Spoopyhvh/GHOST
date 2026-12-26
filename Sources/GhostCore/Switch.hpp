#pragma once
#include "Model.hpp"
#include <charconv>
#include <regex>

namespace ghost {
struct SwitchView {
  U guard, dispatch, table, fallback;
  Str selector;
  Vec<std::optional<U>> targets;
  U first = 0; // first instruction required for a guarded dispatch
};

inline std::optional<U> switchImmediate(Str value) {
  if (value.starts_with("#")) value.erase(0, 1);
  int radix = value.starts_with("0x") ? 16 : 10;
  if (radix == 16) value.erase(0, 2);
  U n;
  auto [end, error] = std::from_chars(value.data(), value.data()+value.size(), n, radix);
  if (error != std::errc{} || end != value.data()+value.size()) return {};
  return n;
}

inline Str x86Wide(const Str &r) {
  static const std::map<Str,Str> names{{"eax","rax"},{"ebx","rbx"},{"ecx","rcx"},
    {"edx","rdx"},{"edi","rdi"},{"esi","rsi"},{"ebp","rbp"},{"esp","rsp"}};
  if (names.contains(r)) return names.at(r);
  if (r.starts_with("r") && r.ends_with("d")) return r.substr(0,r.size()-1);
  return "";
}

// Clang can normalize a selector before checking it, or save the original
// index on the stack before a destructive SUB/JA range check. Require an
// adjacent store/reload pair with no intervening memory access in the latter.
struct TableGuard {
  size_t first, guard;
  Str selector;
};
inline std::optional<TableGuard> x86TableGuard(std::span<const Ins> code, size_t base, const Str &index) {
  if (base < 3 || index == "rsp" || index == "rbp") return {};
  static const std::regex full(R"(r(ax|bx|cx|dx|si|di|bp|sp|[89]|1[0-5]))");
  static const std::regex reload(R"((r[a-z0-9]+), (qword ptr \[rbp - [0-9a-fx]+\]))");
  std::smatch parts;
  const auto &last = code[base-1];
  // CMP r8/16 bounds a narrow selector when MOVZX copies that very
  // operand to the full table index on the guarded fallthrough.
  if (last.mnemonic == "movzx") {
    static const std::regex narrow(R"(([a-z0-9]+), ([a-z0-9]+))");
    if (!std::regex_match(last.operands, parts, narrow) || x86Wide(parts[1]) != index ||
        code[base-3].mnemonic != "cmp" || !code[base-3].operands.starts_with(parts[2].str() + ", "))
      return {};
    return TableGuard{base-3, base-3, parts[2]};
  }
  if (base >= 4 && last.mnemonic == "mov" && std::regex_match(last.operands, parts, reload) &&
      parts[1].str() == index) {
    const Str slot = parts[2];
    const auto &store = code[base-4], &sub = code[base-3];
    if (store.mnemonic != "mov" || sub.mnemonic != "sub" ||
        !store.operands.starts_with(slot + ", ")) return {};
    const Str saved = store.operands.substr(slot.size()+2);
    const Str selector = sub.operands.substr(0, sub.operands.find(','));
    if (saved == "rbp" || saved == "rsp" || selector == "ebp" || selector == "esp") return {};
    // SUB r64 checks all the bits in the original spill.
    if (saved == selector && std::regex_match(saved, full))
      return TableGuard{base-4, base-3, selector};
    // For SUB r32, the saved register must be the zero-extended selector.
    if (base < 5 || x86Wide(selector).empty()) return {};
    const auto &copy = code[base-5];
    const Str dest = copy.operands.substr(0, copy.operands.find(','));
    if (copy.mnemonic == "mov" && copy.operands == dest + ", " + selector && x86Wide(dest) == saved)
      return TableGuard{base-5, base-3, selector};
    return {};
  }
  // Allow up to two unrelated register moves/clears on the fallthrough.
  size_t pos = base;
  static const std::regex regs(R"(([a-z][a-z0-9]*), ([a-z][a-z0-9]*))");
  while (pos >= 4 && base-pos < 2) {
    const auto &op = code[pos-1];
    if ((op.mnemonic != "mov" && op.mnemonic != "xor") || !std::regex_match(op.operands, parts, regs))
      break;
    const Str dst = parts[1];
    if ((x86Wide(dst).empty() && !std::regex_match(dst, full)) || dst == index || x86Wide(dst) == index)
      return {};
    --pos;
  }
  const auto &cmp = code[pos-2], &normalize = code[pos-3];
  const Str selector = cmp.operands.substr(0, cmp.operands.find(','));
  if (cmp.mnemonic != "cmp" || x86Wide(selector) != index) return {};
  // Checking only the low word does not bound a 64-bit index unless the
  // instruction immediately before the check zeroed its upper half.
  if ((normalize.mnemonic == "dec" && normalize.operands == selector) ||
      ((normalize.mnemonic == "add" || normalize.mnemonic == "sub" ||
        normalize.mnemonic == "and" || normalize.mnemonic == "lea") &&
       normalize.operands.starts_with(selector + ", ")))
    return TableGuard{pos-3, pos-2, selector};
  return {};
}

// Describe dispatch on the guarded fallthrough path. This is presentation
// evidence, independent of the scalar proof engine's control-flow model.
inline std::optional<SwitchView> recoverSwitch(const Image &m, std::span<const Ins> code,
                                              size_t jump, const std::set<U> &starts) {
  const bool arm = m.arch == "arm64";
  if ((!arm && m.arch != "x86_64") || m.file.big || !code[jump].indirectOperand ||
      code[jump].flow != "jump" || code[jump].mnemonic != (arm ? "br" : "jmp")) return {};
  const size_t tail = arm ? 6 : 4;
  if (jump < tail + 2) return {};
  size_t i = jump + 1 - tail;
  U table = 0, origin = 0;
  Str index;
  unsigned width = 4;
  std::smatch parts;
  const auto &base = code[i];
  std::optional<TableGuard> normalized;
  if (arm) {
    static const std::regex page(R"((x[0-9]+), (#[0-9a-fx]+))");
    if (base.mnemonic != "adrp" || !std::regex_match(base.operands,parts,page)) return {};
    const Str tableReg = parts[1];
    auto pageAddress = switchImmediate(parts[2]);
    const auto &add = code[i+1], &adr = code[i+2], &load = code[i+3], &scaled = code[i+4];
    const Str prefix = tableReg + ", " + tableReg + ", ";
    if (!pageAddress || add.mnemonic != "add" || !add.operands.starts_with(prefix)) return {};
    auto off = switchImmediate(add.operands.substr(prefix.size()));
    if (!off || *off > 4095 || *pageAddress > UINT64_MAX-*off ||
        adr.mnemonic != "adr" || !std::regex_match(adr.operands,parts,page)) return {};
    table = *pageAddress + *off;
    const Str originReg = parts[1];
    auto targetBase = switchImmediate(parts[2]);
    if (!targetBase || originReg == tableReg || code[jump].operands != originReg) return {};
    origin = *targetBase;
    // ARM64 -O0 can spill a selector before SUBS, then reload it for a
    // signed word offset from ADR. Require the exact same slot and size.
    if (load.mnemonic == "ldrsw") {
      static const std::regex wordLoad(R"((x[0-9]+), \[(x[0-9]+), (x[0-9]+), lsl #2\])");
      if (i < 4 || !std::regex_match(load.operands, parts, wordLoad) || parts[2].str() != tableReg)
        return {};
      const Str delta = parts[1];
      index = parts[3];
      if (index == tableReg || index == originReg || delta == originReg ||
          scaled.mnemonic != "add" || scaled.operands != originReg+", "+originReg+", "+delta) return {};
      const auto &store = code[i-4], &sub = code[i-3], &reload = code[i-1];
      static const std::regex spill(R"((x[0-9]+), (\[sp(?:, #[0-9a-fx]+)?\]))");
      if (store.mnemonic != "str" || !std::regex_match(store.operands, parts, spill) ||
          reload.mnemonic != "ldr" || reload.operands != index + ", " + parts[2].str() ||
          sub.mnemonic != "subs") return {};
      normalized = TableGuard{i-4, i-3, parts[1]};
    } else {
      static const std::regex byteLoad(R"((w[0-9]+), \[(x[0-9]+), (x[0-9]+)\])");
      if (load.mnemonic != "ldrb" || !std::regex_match(load.operands,parts,byteLoad) ||
          parts[2].str() != tableReg) return {};
      index = parts[3];
      const Str delta = "x"+parts[1].str().substr(1);
      if (index == tableReg || index == originReg || delta == originReg ||
          scaled.mnemonic != "add" || scaled.operands != originReg+", "+originReg+", "+delta+", lsl #2") return {};
      width = 1;
    }
  } else {
    const auto &load = code[i+1], &add = code[i+2];
    if (base.mnemonic != "lea" || !base.lea || base.lea->base != "rip" ||
        !base.lea->index.empty() || base.dataRefs.size()!=1 || !base.lea->dest.starts_with("r")) return {};
    const Str tableReg = base.lea->dest;
    static const std::regex indexed(R"((r[a-z0-9]+), dword ptr \[(r[a-z0-9]+) \+ (r[a-z0-9]+)\*4\])");
    if (load.mnemonic != "movsxd" || !std::regex_match(load.operands,parts,indexed) ||
        parts[2].str() != tableReg) return {};
    const Str delta = parts[1];
    index = parts[3];
    if (delta == tableReg || index == tableReg || add.mnemonic != "add") return {};
    const auto &target = code[jump].operands;
    if (!((add.operands == delta+", "+tableReg && target == delta) ||
          (add.operands == tableReg+", "+delta && target == tableReg))) return {};
    normalized = x86TableGuard(code, i, index);
    if (!normalized && target != delta) return {};
    origin = table = base.dataRefs[0];
  }
  Str selector;
  if (normalized) {
    selector = normalized->selector;
    i = normalized->guard + 2;
    // No direct branch may bypass the definition, guard or spill.
    for (const auto &ins : code)
      if (ins.direct && ins.target > code[normalized->first].va && ins.target <= code[jump].va)
        return {};
  } else {
    // The 32-bit move zero-extends the checked selector into the table index.
    const auto &copy = code[--i];
    static const std::regex move(R"(([a-z][a-z0-9]*), ([a-z][a-z0-9]*))");
    if (copy.mnemonic != "mov" || !std::regex_match(copy.operands,parts,move)) return {};
    Str dest = parts[1];
    selector = parts[2];
    if (arm ? (!dest.starts_with("w") || !selector.starts_with("w") || index != "x"+dest.substr(1))
            : (x86Wide(dest) != index || x86Wide(selector).empty())) return {};
    if (i >= 2 && code[i-1].mnemonic=="mov" &&
        code[i-1].operands == (arm ? "x29, sp" : "rbp, rsp") &&
        code[i-2].mnemonic == (arm ? "stp" : "push") &&
        code[i-2].operands == (arm ? "x29, x30, [sp, #-0x10]!" : "rbp")) {
      if (selector == "w29" || selector == "ebp" || selector == "esp") return {};
      i -= 2;
    }
  }
  if (i < 2) return {};
  const auto &guard = code[i-2], &branch = code[i-1];
  const Str prefix = arm && normalized ? selector+", "+selector+", " : selector+", ";
  if ((!normalized && guard.mnemonic != "cmp") || !guard.operands.starts_with(prefix) ||
      branch.mnemonic != (arm ? "b.hi" : "ja") || !branch.direct || !starts.contains(branch.target)) return {};
  auto max = switchImmediate(guard.operands.substr(prefix.size()));
  if (!max || *max > 255 || *max == 0) return {};
  for (size_t n=normalized ? normalized->first : i-2;n<=jump;n++)
    if (code[n].needsRelocation || (n<jump && code[n].va+code[n].size!=code[n+1].va)) return {};
  const U count = *max + 1;
  const U size = count * width;
  if (table > UINT64_MAX - size) return {};
  const Section *section = nullptr;
  for (const auto &s : m.sections) {
    if (s.va >= table + size || s.va + s.size <= table) continue;
    if (section || (s.permissions & 2) || table < s.va) return {};
    section = &s;
  }
  if (!section) return {};
  const U delta = table - section->va;
  const U backed = std::min(section->size, section->fileSize);
  const U available = delta < backed ? (backed - delta) / width : 0;
  SwitchView result{guard.va, code[jump].va, table, branch.target, selector, {}};
  result.first = normalized ? code[normalized->first].va : guard.va;
  for (U n = 0; n < count; n++) {
    std::optional<U> target;
    if (n < available) {
      const U pos = section->offset + delta + n * width;
      const U value = m.file.num(pos, width);
      const int64_t displacement = width == 1 ? int64_t(value * 4) : int64_t(int32_t(value));
      const bool fits = displacement >= 0 ? U(displacement) <= UINT64_MAX - origin
                                          : U(-displacement) <= origin;
      const U destination = origin + displacement;
      const U filePos = m.sliceOffset + pos;
      auto fix = m.pendingFixups.lower_bound(filePos);
      if (normalized && fits && destination > code[normalized->first].va && destination <= code[jump].va) return {};
      if (fits && starts.contains(destination) &&
          !(destination >= table && destination - table < size) &&
          (fix == m.pendingFixups.end() || *fix - filePos >= width))
        target = destination;
    }
    result.targets.push_back(target);
  }
  return result;
}
} // namespace ghost
