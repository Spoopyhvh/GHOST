#pragma once
#include "IntrinsicText.hpp"
#include "CallingConvention.hpp"

namespace ghost::besteffort {
// A short straight-line leaf can have a private register convention.
// Require a concrete producer and a caller-side use before an overwrite.
// The maps hold example instruction addresses, never an inferred prototype.
struct CallerState {
  std::map<Str, U> inputs, producers, consumers;
  Vec<U> callers;
  bool epilogue = false;
  bool active() const { return !callers.empty(); }
};

inline const Ins *instructionAt(const Vec<Ins> &code, U address) {
  auto pos = std::lower_bound(code.begin(), code.end(), address, [](const Ins &i, U va) { return i.va < va; });
  return pos != code.end() && pos->va == address ? &*pos : nullptr;
}

// Capstone reports the old destination for some aliases of bitfield
// instructions. Shifts, extracts and extensions read only named sources.
inline RegisterEffects armBoundaryEffects(const Ins &i) {
  auto effect = registerEffects(i, true);
  if (!effect.known) return effect;
  const Str &name = i.mnemonic;
  if (name == "lsr" || name == "lsl" || name == "asr" || name == "ror" ||
      name == "ubfx" || name == "sbfx" || name == "ubfiz" || name == "sbfiz" ||
      name == "sxtb" || name == "sxth" || name == "sxtw" || name == "uxtb" || name == "uxth" || name == "uxtw") {
    const auto parts = splitOperands(i.operands);
    if (parts.size() < 2) return {};
    effect.reads.clear();
    for (size_t n = 1; n < parts.size(); n++) {
      if (parts[n].starts_with("#")) continue;
      const auto source = carrier(parts[n], true);
      if (source.kind == Carrier::unknown) return {};
      if (source.kind == Carrier::value) effect.reads.push_back(source.name);
    }
  } else if (name == "eor" || name == "sub") {
    const auto parts = splitOperands(i.operands);
    if (parts.size() == 3 && parts[1] == parts[2]) effect.reads.clear();
  }
  return effect;
}

enum class ArmSearch { Fallthrough, Forward };

// Follow both sides of local branches. A direct call can itself consume the
// live value. Trace its entry, never assume it preserved a register on return.
inline std::map<Str, U> armConsumers(const Analysis &analysis, U after, const std::map<Str, U> &written,
                                     ArmSearch order) {
  std::map<Str, U> reads;
  using Names = std::set<Str>;
  Names live;
  for (const auto &[r, va] : written) live.insert(r);
  std::map<U, Names> seen;
  Vec<std::pair<U, Names>> pending{{after, live}};
  for (unsigned count = 0; !pending.empty() && count < 192; ++count) {
    auto [va, regs] = std::move(pending.back());
    pending.pop_back();
    const auto *i = instructionAt(analysis.ins, va);
    if (!i || i->needsRelocation || i->size != 4) continue;
    auto &visited = seen[va];
    std::erase_if(regs, [&](const Str &r) { return reads.contains(r) || !visited.insert(r).second; });
    if (regs.empty()) continue;
    if (i->flow == "jump" || i->flow == "call") {
      if (i->direct && (i->mnemonic == "b" || i->mnemonic == "bl"))
        pending.emplace_back(i->target, std::move(regs));
      continue;
    }
    if (i->flow == "conditional") {
      if (!i->direct) continue;
      if (i->mnemonic.starts_with("b.") && i->mnemonic != "b.al" && i->mnemonic != "b.nv") {
        if (regs.contains("flags")) reads.emplace("flags", va);
      } else if (i->mnemonic == "cbz" || i->mnemonic == "cbnz" || i->mnemonic == "tbz" || i->mnemonic == "tbnz") {
        const auto reg = carrier(i->operands.substr(0, i->operands.find(',')), true);
        if (regs.contains(reg.name)) reads.emplace(reg.name, va);
      } else continue;
      // For best-effort annotations, visit an outer forward exit before a long
      // fallthrough eats the budget. Keep the modeled-status walk stable.
      if (order == ArmSearch::Forward && pending.empty() && i->target > va) {
        pending.emplace_back(va + i->size, regs);
        pending.emplace_back(i->target, std::move(regs));
        continue;
      }
      pending.emplace_back(i->target, regs);
    } else {
      if (i->flow != "next") continue;
      const auto effect = armBoundaryEffects(*i);
      if (!effect.known) continue;
      for (const auto &r : effect.reads)
        if (regs.contains(r)) reads.emplace(r, va);
      for (const auto &r : effect.writes) regs.erase(r);
    }
    if (!regs.empty()) pending.emplace_back(va + i->size, std::move(regs));
  }
  return reads;
}

inline CallerState armCallerState(const Analysis &analysis, U start, const Convention &abi,
                                     std::optional<U> site = {}, ArmSearch order = ArmSearch::Fallthrough) {
  const auto refs = analysis.directReferences.find(start);
  if (refs == analysis.directReferences.end()) return {};
  const auto f = std::lower_bound(analysis.funcs.begin(), analysis.funcs.end(), start,
                                  [](const Function &f, U va) { return f.start < va; });
  if (f == analysis.funcs.end() || f->start != start || f->end <= start || f->end - start > 128) return {};
  CallerState state;
  std::map<Str, U> written;
  bool restore = true, returned = false;
  for (U va = start; va < f->end; va += 4) {
    const auto *i = instructionAt(analysis.ins, va);
    if (!i || i->needsRelocation || i->size != 4) return {};
    if (i->mnemonic == "ret" && i->operands.empty()) {
      returned = true;
      break;
    }
    if (i->flow != "next") return {};
    auto effect = armBoundaryEffects(*i);
    if (!effect.known) return {};
    // Do not mistake an ordinary prologue saving registers for live inputs.
    if ((i->mnemonic == "sub" && i->operands.starts_with("sp,")) ||
        (i->mnemonic.starts_with("st") && i->operands.find("[sp, #-") != Str::npos && i->operands.ends_with("!")))
      return {};
    restore &= (i->mnemonic == "ldp" && i->operands.find("[sp") != Str::npos &&
                i->operands.find("#-") == Str::npos && !i->operands.ends_with("!")) ||
               (i->mnemonic == "add" && i->operands.starts_with("sp, sp, #"));
    for (const auto &r : effect.reads)
      if (!written.contains(r) && (r == "sp" || (r.starts_with("x") && r != "x30" &&
          std::find(abi.integers.begin(), abi.integers.end(), r) == abi.integers.end())))
        state.inputs.emplace(r, va);
    for (const auto &r : effect.writes)
      if (r == "flags" || r == "sp" || r.starts_with("x")) written[r] = va;
  }
  if (!returned) return {};
  written.erase(abi.results.front()); // retain x1 when a caller explicitly consumes it
  written.erase("x30");
  if (state.inputs.empty() && written.empty()) return {};
  auto record = [&](U va) {
    const auto *ref = instructionAt(analysis.ins, va);
    if (!ref || ref->target != start) return;
    if (ref->mnemonic == "b") {
      if (!restore || !written.contains("sp")) return;
      state.epilogue = true;
      state.producers = written;
    } else {
      const auto reads = armConsumers(analysis, va + 4, written, order);
      if (reads.empty() && state.inputs.empty()) return;
      for (const auto &[r, read] : reads) {
        state.consumers.emplace(r, read);
        state.producers.emplace(r, written.at(r));
      }
    }
    state.callers.push_back(va);
  };
  if (site) record(*site);
  else
    for (size_t i = 0; i < std::min<size_t>(32, refs->second.size()); ++i)
      record(refs->second[i]);
  return state;
}

// Follow checked integer uses until overwritten. A subsequent direct call
// can consume the value, but a call is never assumed to preserve it.
inline std::map<Str, U> sysvConsumers(const Analysis &a, U after, const std::map<Str, U> &written) {
  using Names = std::set<Str>;
  std::map<Str, U> reads;
  Names live;
  for (const auto &[r, va] : written) live.insert(r);
  std::map<U, Names> seen;
  Vec<std::pair<U, Names>> pending{{after, live}};
  for (unsigned steps = 0; !pending.empty() && steps < 192; ++steps) {
    auto [va, regs] = std::move(pending.back());
    pending.pop_back();
    const auto *i = instructionAt(a.ins, va);
    if (!i || i->needsRelocation) continue;
    auto &visited = seen[va];
    std::erase_if(regs, [&](const Str &r) { return reads.contains(r) || !visited.insert(r).second; });
    if (regs.empty()) continue;
    if (i->flow == "jump" || i->flow == "call") {
      if (i->direct) pending.emplace_back(i->target, std::move(regs));
      continue;
    }
    if (i->flow == "conditional") {
      if (!i->direct) continue;
      for (const auto &read : i->reads) {
        const auto reg = carrier(read, false);
        if (regs.contains(reg.name)) reads.emplace(reg.name, va);
      }
      pending.emplace_back(i->target, regs);
    } else {
      if (i->flow != "next") continue;
      const auto effect = registerEffects(*i, false);
      if (!effect.known) continue;
      // A zero idiom does not consume the old value. The preservation
      // read added by registerEffects for e.g. MOV DL is not a use.
      // Stop at such writes instead of attributing a later byte read
      // to the earlier producer.
      const auto parts = splitOperands(i->operands);
      const bool clear = (i->mnemonic == "xor" || i->mnemonic == "sub") &&
                         parts.size() == 2 && parts[0] == parts[1];
      if (!clear)
        for (const auto &read : i->reads) {
          const auto reg = carrier(read, false);
          if (regs.contains(reg.name)) reads.emplace(reg.name, va);
        }
      for (const auto &r : effect.writes) regs.erase(r);
    }
    if (!regs.empty()) pending.emplace_back(va + i->size, std::move(regs));
  }
  return reads;
}

// Like the ARM64 leaf check, require one straight path, a last producer
// and a concrete reader. Ignore the stack, preserved registers and SIMD.
inline CallerState sysvCallerState(const Analysis &a, U start, const Convention &abi, std::optional<U> site = {}) {
  const auto refs = a.directReferences.find(start);
  if (abi.name != "System V x86-64" || refs == a.directReferences.end()) return {};
  const auto f = std::lower_bound(a.funcs.begin(), a.funcs.end(), start,
                                 [](const Function &f, U va) { return f.start < va; });
  if (f == a.funcs.end() || f->start != start || f->end <= start || f->end - start > 128) return {};
  std::map<Str, U> written;
  bool returned = false;
  for (U va = start; va < f->end;) {
    const auto *i = instructionAt(a.ins, va);
    if (!i || !i->size || i->needsRelocation) return {};
    if (i->mnemonic == "ret" && i->operands.empty()) {
      returned = true;
      break;
    }
    if (i->flow != "next") return {};
    const auto effect = registerEffects(*i, false);
    if (!effect.known) return {};
    for (const auto &r : effect.writes) {
      if (r == "flags") {
        // A partial or undefined flags result does not prove a producer.
        static const std::set<Str> full = {"add", "adc", "sub", "sbb", "cmp", "and", "or", "xor", "test", "neg"};
        if (!full.contains(i->mnemonic)) {
          written.erase(r);
          continue;
        }
      } else if (!r.starts_with("r") || r == "rax" || abi.kept.contains(r)) continue;
      written[r] = va;
    }
    va += i->size;
  }
  if (!returned || written.empty()) return {};
  CallerState state;
  auto record = [&](U va) {
    const auto *ref = instructionAt(a.ins, va);
    if (!ref || ref->target != start || ref->mnemonic != "call" || !ref->direct || ref->needsRelocation) return;
    const auto reads = sysvConsumers(a, va + ref->size, written);
    if (reads.empty()) return;
    for (const auto &[r, read] : reads) {
      state.consumers.emplace(r, read);
      state.producers.emplace(r, written.at(r));
    }
    state.callers.push_back(va);
  };
  if (site) record(*site);
  else
    for (size_t j = 0; j < std::min<size_t>(32, refs->second.size()); ++j) record(refs->second[j]);
  return state;
}
} // namespace ghost::besteffort
