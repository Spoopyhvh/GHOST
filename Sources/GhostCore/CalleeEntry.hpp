#pragma once
#include "CallingConvention.hpp"
#include "IntrinsicText.hpp"
namespace ghost::besteffort {
// Evidence only. An absent entry means that nothing was seen.
struct CalleeEntry {
  std::set<Str> integers; // argument registers that still hold the caller's value
  std::optional<U> x8Store; // direct store via the incoming ARM64 indirect result register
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
    if (branch ? !i->direct : i->flow != "next" || !registerEffects(*i, arm).known) continue;
    const auto operands = splitOperands(i->operands);
    const auto &name = i->mnemonic;
    const bool cleared = operands.size() >= 2 && operands.back() == operands[operands.size() - 2] &&
                         (arm ? name == "eor" || name == "sub" : name == "xor" || name == "sub" || name == "sbb");
    // Use explicit reads. Preserving high bits on a partial write is not
    // itself evidence of consumption. PUSH can be a save or alignment.
    if (!cleared && name != "push" && name != "nop")
      for (const auto &r : i->reads) {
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
        out.firstStack |= inner.firstStack;
        out.stack |= inner.stack;
      }
      break;
    }
    if (i->flow == "conditional" && i->direct && i->target > next) {
      auto skipped = i + 1;
      for (; skipped != code.end() && skipped->va == next && next < i->target && skipped->flow == "next" &&
             skipped->mnemonic != ".unknown"; ++skipped) {
        next = skipped->va + skipped->size;
        for (const auto &r : skipped->writes)
          if (const auto c = carrier(r, arm); c.kind == Carrier::value) {
            offsets.erase(c.name);
          }
      }
      if (next != i->target) break;
      i = skipped - 1;
      continue;
    }
    if (i->flow != "next") break;
    std::map<Str, int64_t> changed;
    if (!offsets.empty()) {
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
      if (i->lea && i->lea->index.empty() && registerBits(i->lea->dest, arm) == 64)
        if (const auto base = offsetOf(i->lea->base)) {
          const Str to = carrier(i->lea->dest, arm).name;
          changed[to] = *base + i->lea->disp;
          out.stack |= changed[to] == arguments && to != pointer && to != frame;
        }
      if (const auto update = baseUpdate(*i, arm)) {
        if (offsets.contains(update->source)) changed[update->dest] = offsets[update->source] + update->delta;
      } else if (operands.size() >= 2 && registerBits(operands[0], arm) == 64) {
        const Str to = carrier(operands[0], arm).name;
        // ADD and SUB name their first source on ARM64 only.
        const bool sum = name == "add" || name == "sub";
        const auto base = offsetOf(operands[sum && !arm ? 0 : 1]);
        const auto by = sum && operands.size() == (arm ? 3 : 2) ? integerText(operands.back()) : std::nullopt;
        if (base && name == "mov" && operands.size() == 2) changed[to] = *base;
        if (base && by) changed[to] = name == "add" ? *base + *by : *base - *by;
        if (const auto it = changed.find(to); arm && it != changed.end() && to != pointer && to != frame)
          out.firstStack |= it->second == arguments;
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
