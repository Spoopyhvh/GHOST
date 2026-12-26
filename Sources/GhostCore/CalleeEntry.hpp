#pragma once
#include "CallerState.hpp"
#include "MemoryAccess.hpp"
namespace ghost::besteffort {
// Evidence only. An absent entry means that nothing was seen.
struct CalleeEntry {
  std::set<Str> integers; // argument registers that still hold the caller's value
  std::optional<U> x8Store; // direct store via the incoming ARM64 indirect result register
  std::optional<U> stackObject; // incoming address or indexed load, no known object size
  int64_t requiredEnd = 0; // fixed part of the incoming access, relative to the first slot
  bool indexed = false;
  bool firstStack = false; // reads the first slot or takes its address
  bool stack = false;     // loads a stack argument or takes the address of the first
};
// Each bit denotes an incoming value that can still reach the instruction.
// A join takes the union. Revisit only for new bits, including at a loop
// header. Never resume after a call, but follow a resolved direct callee
// for the same forwarded-register evidence as a straight-line wrapper.
inline std::set<Str> entryReads(const Vec<Ins> &code, U start, bool arm, const Convention &abi) {
  struct Path { U va; unsigned live, depth; };
  Vec<Path> todo{{start, (1u << abi.integers.size()) - 1, 0}};
  std::map<std::pair<U, unsigned>, unsigned> seen;
  std::set<Str> found;
  auto bit = [&](const Str &r) {
    const auto it = std::find(abi.integers.begin(), abi.integers.end(), r);
    return it == abi.integers.end() ? 0u : 1u << (it - abi.integers.begin());
  };
  for (size_t k = 0; k < todo.size() && k < 64; ++k) {
    auto [va, live, depth] = todo[k];
    auto &prior = seen[{va, depth}];
    live &= ~prior;
    if (!live) continue;
    prior |= live;
    const auto i = std::lower_bound(code.begin(), code.end(), va, [](const Ins &i, U v) { return i.va < v; });
    if (i == code.end() || i->va != va || i->needsRelocation) continue;
    if (i->flow == "call" || i->flow == "jump") {
      if (i->direct && (i->flow == "jump" || depth < 3))
        todo.push_back({i->target, live, depth + (i->flow == "call")});
      continue;
    }
    const bool branch = i->flow == "conditional";
    RegisterEffects effects;
    if (branch) {
      if (!i->direct) continue;
    } else {
      if (i->flow != "next") continue;
      effects = arm ? armBoundaryEffects(*i) : registerEffects(*i, false);
      if (!effects.known) continue;
    }
    const auto operands = splitOperands(i->operands);
    const auto &name = i->mnemonic;
    const bool cleared = operands.size() >= 2 && operands.back() == operands[operands.size() - 2] &&
                         (arm ? name == "eor" || name == "sub" : name == "xor" || name == "sub" || name == "sbb");
    // Use explicit reads. Preserving high bits on a partial write is not
    // itself evidence of consumption. PUSH can be a save or alignment.
    if (!cleared && name != "push" && name != "nop")
      for (const auto &r : arm && !branch ? effects.reads : i->reads) {
        const auto reg = carrier(r, arm);
        if (live & bit(reg.name)) found.insert(reg.name);
      }
    for (const auto &r : i->writes) live &= ~bit(carrier(r, arm).name);
    if (branch) todo.push_back({i->target, live, depth});
    todo.push_back({va + i->size, live, depth});
  }
  return found;
}

// Keep stack offsets and indirect-result bases on the common entry path.
// A variadic x86-64 function can skip its vector-register saves.
inline CalleeEntry calleeEntry(const Vec<Ins> &code, U start, bool arm, const Convention &abi, unsigned depth = 0) {
  CalleeEntry out;
  if (!abi.known() || depth > 3) return out;
  auto i = std::lower_bound(code.begin(), code.end(), start, [](const Ins &i, U v) { return i.va < v; });
  if (!depth) out.integers = entryReads(code, start, arm, abi);
  std::set<Str> resultBases;
  if (arm && abi.name == "Apple ARM64") resultBases.insert("x8");
  // Offsets from the stack pointer at entry. The first stack argument is there
  // on ARM64 and above the return address on x86-64. Microsoft x64 has its
  // shadow space in between, which is not an argument.
  const Str pointer = arm ? "sp" : "rsp", frame = arm ? "x29" : "rbp";
  const int64_t arguments = arm ? 0 : 8;
  std::map<Str, int64_t> offsets;
  if (!abi.shadow) offsets[pointer] = 0;
  auto offsetOf = [&](const Str &r) -> std::optional<int64_t> {
    const auto it = offsets.find(carrier(r, arm).name);
    return it == offsets.end() ? std::nullopt : std::optional(it->second);
  };
  bool variadicSaves = false;
  U next = start;
  for (unsigned count = 0; i != code.end() && i->va == next && count < 64; ++i, ++count) {
    next = i->va + i->size;
    if (i->mnemonic == ".unknown" || i->needsRelocation) break;
    const auto operands = splitOperands(i->operands);
    const Str &name = i->mnemonic;
    // A direct store at offset zero through the incoming x8 or a whole
    // register copy is evidence for an indirect result. Stop at any fork.
    if (!resultBases.empty() && !out.x8Store) {
      const auto effect = registerEffects(*i, true);
      if (i->flow != "next" || !effect.known) resultBases.clear();
      else {
        if ((name == "str" || name == "stp") && operands.size() == (name == "str" ? 2 : 3))
          for (const auto &base : resultBases)
            if (operands.back() == "[" + base + "]") out.x8Store = i->va;
        const bool copy = name == "mov" && operands.size() == 2 &&
            operands.front().starts_with("x") && resultBases.contains(operands[1]);
        for (const auto &reg : effect.writes) resultBases.erase(reg);
        if (copy) resultBases.insert(operands.front());
      }
    }
    if (i->flow == "jump") {
      if (i->direct && (i->target < start || i->target >= next) && offsetOf(pointer) == 0) {
        const auto inner = calleeEntry(code, i->target, arm, abi, depth + 1);
        if (!out.stackObject) out.stackObject = inner.stackObject;
        out.requiredEnd = std::max(out.requiredEnd, inner.requiredEnd);
        out.indexed |= inner.indexed;
        out.firstStack |= inner.firstStack;
        out.stack |= inner.stack;
      }
      break;
    }
    if (i->flow == "conditional" && i->direct && i->target > next) {
      auto skipped = i + 1;
      for (; skipped != code.end() && skipped->va == next && next < i->target && skipped->flow == "next" &&
             count + (skipped - i) < 64 && !skipped->needsRelocation &&
             registerEffects(*skipped, arm).known; ++skipped) {
        next = skipped->va + skipped->size;
        for (const auto &r : skipped->writes)
          if (const auto c = carrier(r, arm); c.kind == Carrier::value) {
            offsets.erase(c.name);
          }
      }
      if (next != i->target) break;
      // System V variadic functions conditionally save the vector bank
      // based on AL. Their va_list always forms an overflow-area pointer,
      // even for calls whose arguments all fit in registers.
      if (!arm && i != code.begin() && (i - 1)->mnemonic == "test" && (i - 1)->operands == "al, al" &&
          i->mnemonic == "je" && skipped - i == 9) {
        bool saves = true;
        for (int v = 0; v < 8; ++v) {
          const auto access = memoryAccesses(i[v + 1], false, false);
          saves &= access && access->size() == 1 && access->front().store &&
                   access->front().bytes == 16 && access->front().value == "xmm" + std::to_string(v);
        }
        variadicSaves |= saves;
      }
      count += skipped - i - 1;
      i = skipped - 1;
      continue;
    }
    if (i->flow != "next" || !registerEffects(*i, arm).known) break;
    std::map<Str, int64_t> changed;
    if (!offsets.empty()) {
      auto incoming = [&](int64_t offset, unsigned width, bool indexed) {
        if (offset < arguments) return;
        out.stackObject = i->va;
        out.requiredEnd = std::max(out.requiredEnd, offset - arguments + width);
        out.indexed |= indexed;
      };
      // Only the fixed part of an indexed address is known here. Do not
      // treat the displacement as an object size or a fixed argument slot.
      if (i->operands.find('[') != Str::npos) {
        auto accesses = memoryAccesses(*i, arm, false);
        if (!arm && !accesses && operands.size() == 2 && operands[1].find('[') != Str::npos &&
            registerEffects(*i, false).known && name != "lea") {
          // A memory source of an arithmetic instruction is a load too.
          Ins load = *i;
          load.mnemonic = "mov";
          load.operands = (operands[1].starts_with("qword") ? "rax, " : "eax, ") + operands[1];
          accesses = memoryAccesses(load, false, false);
        }
        if (accesses)
          for (const auto &access : *accesses) {
            if (access.store || access.at.index.empty()) continue;
            auto base = offsetOf(access.at.base);
            if (!base && access.at.scale == 1) base = offsetOf(access.at.index);
            if (base) incoming(*base + access.at.offset, access.bytes, true);
          }
      }
      // Loads. A memory operand in front is a destination, except in a comparison.
      const bool compare = name == "cmp" || name == "test";
      for (size_t k = 0; k < operands.size(); k++) {
        const auto open = operands[k].find('[');
        if (open == Str::npos || !operands[k].ends_with("]") || name == "lea" || name == "nop" ||
            (arm ? !name.starts_with("ld") : !k && !compare))
          continue;
        Str text = operands[k].substr(open + 1, operands[k].size() - open - 2), number;
        if (const auto plus = text.find(arm ? ", " : " + "); plus != Str::npos) {
          number = text.substr(plus + (arm ? 2 : 3));
          text.erase(plus);
        }
        const auto base = offsetOf(text);
        const auto by = number.empty() ? std::optional<int64_t>(0) : integerText(number);
        out.firstStack |= base && by && *base + *by == arguments;
        out.stack |= base && by && *base + *by >= arguments;
      }
      if (i->lea && registerBits(i->lea->dest, arm) == 64) {
        auto base = offsetOf(i->lea->base);
        if (!base && i->lea->scale == 1 && !i->lea->index.empty()) base = offsetOf(i->lea->index);
        if (base) {
          const Str to = carrier(i->lea->dest, arm).name;
          const bool indexed = !i->lea->index.empty();
          const int64_t offset = *base + i->lea->disp;
          if (!indexed) changed[to] = offset;
          if (to != pointer && to != frame) {
            if (!variadicSaves || indexed) incoming(offset, 1, indexed);
            out.stack |= !indexed && offset == arguments;
          }
        }
      }
      if (const auto update = baseUpdate(*i, arm)) {
        if (offsets.contains(update->source)) changed[update->dest] = offsets[update->source] + update->delta;
      } else if (operands.size() >= 2 && registerBits(operands[0], arm) == 64) {
        const Str to = carrier(operands[0], arm).name;
        // ADD and SUB name their first source on ARM64 only.
        const bool sum = name == "add" || name == "sub";
        const auto base = offsetOf(operands[sum && !arm ? 0 : 1]);
        const auto by = sum && operands.size() == (arm ? 3 : 2) ? integerText(operands.back()) : std::nullopt;
        if (arm && base && name == "add" && operands.size() >= 3 &&
            to != pointer && to != frame && carrier(operands[2], true).kind == Carrier::value)
          incoming(*base, 1, true);
        if (base && name == "mov" && operands.size() == 2) changed[to] = *base;
        if (base && by) changed[to] = name == "add" ? *base + *by : *base - *by;
        if (const auto it = changed.find(to); arm && it != changed.end() && to != pointer && to != frame) {
          out.firstStack |= it->second == arguments;
          if (sum) incoming(it->second, 1, false);
        }
        out.stack |= out.firstStack;
      }
    }
    for (const auto &r : i->writes)
      if (const auto c = carrier(r, arm); c.kind == Carrier::value) {
        offsets.erase(c.name);
      }
    for (const auto &[r, offset] : changed) offsets[r] = offset;
  }
  return out;
}
} // namespace ghost::besteffort
