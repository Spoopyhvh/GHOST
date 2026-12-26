#include "ExactInteger.hpp"
#include "Semantics.hpp"
#include "CalleeEntry.hpp"
#include "CallerState.hpp"
#include "Neon.hpp"
#include "CallingConvention.hpp"
#include "Flow.hpp"
#include "Imports.hpp"
#include "Unwind.hpp"
#include "IntegerExpression.hpp"
#include "IntrinsicText.hpp"
#include "RegisterEffects.hpp"
#include "Xmm.hpp"
#include "Switch.hpp"
#include <CommonCrypto/CommonDigest.h>
#include <bit>
#include <functional>
#include <list>
#include <optional>
#include <ranges>
namespace {
using namespace ghost;
using namespace ghost::scalar;
using namespace ghost::flow;
using Names = std::set<Str>;
using Versions = std::map<Str, Str>;
NSString *ns(const Str &s) { return [NSString stringWithUTF8String:s.c_str()]; }
NSString *addr(U n) {
  return [NSString stringWithFormat:@"0x%llx", (unsigned long long)n];
}
NSMutableArray *array() { return [NSMutableArray array]; }
template <class T> NSArray *strings(const T &values) {
  auto result = array();
  for (auto &s : values)
    [result addObject:ns(s)];
  return result;
}
using CallerState = besteffort::CallerState;
NSDictionary *callerDetails(const CallerState &state) {
  auto registers = [](const std::map<Str, U> &uses) {
    auto dict = [NSMutableDictionary dictionary];
    for (const auto &[r, va] : uses) dict[ns(r)] = addr(va);
    return dict;
  };
  auto callers = array();
  for (U va : state.callers) [callers addObject:addr(va)];
  auto inputs = registers(state.inputs), outputs = registers(state.producers);
  return @{@"kind": state.epilogue ? @"epilogue" : @"leaf", @"confidence": @"inferred",
           @"callers": callers, @"inputs": [inputs.allKeys sortedArrayUsingSelector:@selector(compare:)],
           @"outputs": [outputs.allKeys sortedArrayUsingSelector:@selector(compare:)],
           @"inputReads": inputs, @"producers": outputs, @"consumers": registers(state.consumers)};
}
Str callerText(const CallerState &state) {
  Str text = state.epilogue ? "inferred shared epilogue" : "inferred register effects";
  for (const auto *table : {&state.inputs, &state.producers}) {
    if (table->empty()) continue;
    text += table == &state.inputs ? ", reads " : ", writes ";
    for (const auto &[r, va] : *table) text += (r == table->begin()->first ? "" : ", ") + r;
  }
  return text;
}
struct Block {
  U va;
  Vec<Op> ops;
  const Ins *terminal = nullptr;
  Names gen, kill, liveIn, liveOut;
  Versions last;
  int taken = -1, fall = -1;
  Str trailer; // Best-effort note after the last statement.
  Names exits; // Best effort: registers that code past an open exit can read.
};
// How far a best-effort line can be relied on. A line is never better than
// the values it uses.
enum Trust : unsigned { trustModeled, trustInferred, trustUnverified };
struct Definition {
  Str id, op, var;
  U va;
  Vec<Str> args;
  Vec<Str> incoming;
  unsigned operationBits;
  enum State { bottom, constant, unknown } state = bottom;
  U value = 0;
  bool used = false;
  unsigned trust = trustModeled; // best-effort pass only
  std::shared_ptr<const Exact> tree = {}; // best-effort pass only
  // Best effort: byte distance from the stack pointer at function entry.
  enum StackState { undecided, atOffset, notKnown } stack = undecided;
  int64_t stackOffset = 0;
  bool conflict = false; // contradicts unwind information, so nothing relies on it
  Str stackReason;       // why a conflicting offset is unknown
};
struct Program {
  Vec<Block> blocks;
  Graph succ, pred;
  Tree dom, post;
  std::map<int, Set> loops;
  Vec<Definition> defs;
  std::map<Str, size_t> index;
  std::map<U, Vec<Str>> uses;
  Names inputs, variables;
  bool byteStack = false;
  bool wide = false;
  bool bestEffort = false;
  Names read; // Best effort: definitions that a printed line reads.
  std::map<U, NSDictionary *> callDetails;
  std::map<U, U> tailTargets;
  std::set<U> checkedDispatch;
  struct Conflict { U at; Str reg; int64_t found, expected; Str source; };
  Vec<Conflict> conflicts;
  // Calls and returns: checked, without unwind information, or with an
  // offset that was unknown already.
  unsigned stackAgreed = 0, stackNoEvidence = 0, stackNoOffset = 0;
  std::map<U, Vec<const Ins *>> afterNoReturn; // by address of the call
  CallerState callerState;
  std::map<U, Str> secondResults; // by return address
  std::map<U, CallerState> callSites;
  Set beforeNoReturn; // blocks reachable if every call returned
  // An x86 operation with a memory source runs as a load and an operation on
  // registers. The later steps have addresses inside the instruction.
  std::map<U, U> steps;
  U shownAt(U va) const {
    const auto it = steps.find(va);
    return it == steps.end() ? va : it->second;
  }
  // What a load is known to return: a value stored earlier, by definition.
  struct Loaded {
    std::optional<int64_t> slot; // from the stack pointer at entry
    unsigned bytes = 0;
    Str value;             // definition or "#n", empty when not known
    U storedAt = 0;
    bool inferred = false; // relies on a call or unknown store leaving the slot alone
    Vec<Str> overlaps;     // values that the slot partly holds
  };
  std::map<Str, Loaded> loads;     // by definition
  std::map<U, std::optional<int64_t>> storeSlots; // without the constant offset
  // Stores that a call could read as arguments on the stack, in order from the
  // first argument slot. `more`: later slots could hold arguments too.
  struct StackSlot {
    int64_t offset;  // from the stack pointer at the call
    unsigned bytes;
    Str value;
    U storedAt;
    bool object;     // could be part of an object whose address is used
    bool simd;       // scalar SIMD store, requires evidence from the callee
  };
  struct Outgoing {
    bool known = false, more = false;
    Vec<StackSlot> slots;
    std::set<U> firstStores; // distinct stores at a join, never a common SSA value
  };
  std::map<U, Outgoing> outgoing; // by address of the call
  std::set<U> returnSlotWrites; // x86-64 store overlaps the caller's return address
  Names restored; // return address proven to match the one at entry
  bool complete = true, closed = true;
  NSMutableArray *diagnostics = array();
  void issue(U va, Str message) {
    complete = false;
    [diagnostics addObject:@{@"address" : addr(va), @"reason" : ns(message)}];
  }
  void definition(Str id, Str op, Str var, U va, Vec<Str> args = {},
                  Vec<Str> incoming = {}, unsigned operationBits = 0) {
    index[id] = defs.size();
    defs.push_back({id, op, var, va, args, incoming,
                    operationBits ? operationBits : width(var)});
  }
  unsigned width(const Str &var) const {
    if (var.starts_with("stack_byte_"))
      return 8;
    return wide && (!var.starts_with("stack_") || var.ends_with("_u64")) ? 64 : 32;
  }
  void materializeStack(bool bigEndian) {
    Vec<Op *> accesses;
    std::set<std::pair<int, unsigned>> ranges;
    for (auto &block : blocks)
      for (auto &op : block.ops)
        if (op.frameOffset) {
          accesses.push_back(&op);
          ranges.emplace(*op.frameOffset, op.valueBits / 8);
        }
    int end = std::numeric_limits<int>::min();
    for (auto [start, bytes] : ranges) {
      byteStack |= start < end;
      end = std::max(end, start + static_cast<int>(bytes));
    }
    if (byteStack) {
      std::set<int> addresses;
      for (auto [start, bytes] : ranges)
        for (unsigned i = 0; i < bytes; i++)
          addresses.insert(start + static_cast<int>(i));
      if (addresses.size() > 256) {
        issue(accesses.front()->address, "Overlapping local frame exceeds the 256-byte SSA budget");
        return;
      }
    }
    if (byteStack)
      for (auto *op : accesses)
        if (!stackLoad(op->code) && !stackStore(op->code)) {
          issue(op->address, "Overlapping stack accesses include a memory arithmetic or comparison operation outside the byte model");
          return;
        }

    for (auto *op : accesses) {
      const int offset = *op->frameOffset;
      const int size = op->valueBits / 8;
      if (!byteStack) {
        Str slot = "stack_" + std::to_string(-offset);
        if (size == 8)
          slot += "_u64";
        if (stackLoad(op->code))
          op->args = {slot};
        else if (stackStore(op->code))
          op->dest = slot;
        else
          op->args.at(op->stackOperand) = slot;
        continue;
      }
      // The SSA byte variables are in numeric significance order. Their
      // names retain the actual byte addresses relative to entry SP/RSP.
      Vec<Str> bytes;
      for (int i = 0; i < size; i++) {
        const int address = offset + (bigEndian ? size - 1 - i : i);
        bytes.push_back("stack_byte_" + std::to_string(-address));
      }
      if (stackStore(op->code)) {
        op->code = "store.bytes";
        op->storedBytes = std::move(bytes);
      } else {
        op->code = "assemble.bytes";
        op->args = std::move(bytes);
      }
    }
  }
  Str phi(int b, const Str &v) const { return v + "_phi" + std::to_string(b); }
  bool join(int b) const {
    return std::count_if(pred[b].begin(), pred[b].end(),
                         [&](int p) { return dom.visited[p]; }) +
               (b == 0) >
           1;
  }
  Str before(int b, const Str &reg) const {
    for (size_t depth = 0; depth <= blocks.size(); depth++) {
      if (join(b))
        return phi(b, reg);
      if (!b)
        return "in_" + reg;
      auto p = std::find_if(pred[b].begin(), pred[b].end(),
                            [&](int v) { return dom.visited[v]; });
      require(p != pred[b].end(), "missing predecessor in reachable graph");
      b = *p;
      if (auto i = blocks[b].last.find(reg); i != blocks[b].last.end())
        return i->second;
    }
    throw std::runtime_error("SSA predecessor limit");
  }
  Str after(int b, const Str &reg) const {
    auto i = blocks[b].last.find(reg);
    return i == blocks[b].last.end() ? before(b, reg) : i->second;
  }
  // A predicate is meaningful only when every reaching producer agrees on
  // its operation family and width. Values may still merge through SSA phis.
  // Returns false when no reachable operation reads flags.
  template <class F> bool resolveFlags(F unresolvedConsumer) {
    const int n = blocks.size();
    auto observesFlags = [&]() {
      for (int i = 0; i < n; i++)
        if (dom.visited[i] &&
            std::any_of(blocks[i].ops.begin(), blocks[i].ops.end(), consumesFlags))
          return true;
      return false;
    };
    if (!observesFlags())
      return false;
      constexpr U unresolved = 1;
      auto flagState = [](const Op &op) {
        const auto kind = op.code == "compare" ? Flags::subtract : op.flagOutput;
        const auto bits = op.flagBits ? op.flagBits : op.valueBits;
        return U{1} << (1 + (static_cast<unsigned>(kind) - 1) * 4 +
                        (bits == 8 ? 0 : bits == 32 ? 1 : bits == 64 ? 2 : 3));
      };
      Vec<U> flagsOut(n, 0);
      auto incoming = [&](int block) {
        U flags = block == 0 ? unresolved : 0;
        for (int from : pred[block])
          if (dom.visited[from])
            flags |= flagsOut[from];
        return flags;
      };
      auto update = [&](const Op &op, U flags) {
        if (op.code == "compare" || op.flagOutput != Flags::unchanged)
          return flagState(op);
        if (std::find(op.unknownWrites.begin(), op.unknownWrites.end(), "flags") !=
            op.unknownWrites.end())
          return unresolved;
        return op.flagsClobbered || op.code == "opaque" ? unresolved : flags;
      };
      bool changed = true;
      while (changed) {
        changed = false;
        for (int i = 0; i < n; i++)
          if (dom.visited[i]) {
            auto flags = incoming(i);
            for (const auto &op : blocks[i].ops)
              flags = update(op, flags);
            if (flagsOut[i] != flags) {
              flagsOut[i] = flags;
              changed = true;
            }
          }
      }
      for (int i = 0; i < n; i++)
        if (dom.visited[i]) {
          auto flags = incoming(i);
          for (auto &op : blocks[i].ops) {
            if (consumesFlags(op)) {
              const unsigned code = std::countr_zero(flags) - 1;
              // A multiplication defines carry and overflow only. No other
              // producer supports a test of overflow alone.
              const bool overflow = op.relation == "overflow" || op.relation == "no-overflow";
              const auto kind = static_cast<Flags>(code / 4 + 1);
              const bool multiply = kind == Flags::multiply;
              const bool keepsCarry = kind == Flags::increment || kind == Flags::decrement;
              const bool carry = op.relation == "ult" || op.relation == "uge" || op.relation == "ule" || op.relation == "ugt";
              if (flags > unresolved && std::has_single_bit(flags) &&
                  (multiply ? overflow || op.relation == "ult" || op.relation == "uge" : !overflow && !(keepsCarry && carry))) {
                op.flagInput = kind;
                op.predicateBits = std::array{8u, 32u, 64u, 16u}[code % 4];
                if (op.code == "branch")
                  op.valueBits = op.predicateBits;
              } else {
                unresolvedConsumer(op);
              }
            }
            flags = update(op, flags);
          }
        }
    return true;
  }
  void promoteAMD64Frame() {
    // Stage 0 is the original stack, 1 holds saved RBP, 2 has RBP = entry RSP
    // - 8.
    Vec<int> entry(blocks.size(), -1), pending{0};
    entry[0] = 0;
    while (!pending.empty()) {
      int b = pending.back();
      pending.pop_back();
      int stage = entry[b];
      for (auto &op : blocks[b].ops) {
        auto fail = [&]() { issue(op.address, "Unproven AMD64 frame state"); };
        if (op.code == "frame.save") {
          if (stage) {
            fail();
            return;
          }
          stage = 1;
        } else if (op.code == "frame.establish") {
          if (stage != 1) {
            fail();
            return;
          }
          stage = 2;
        } else if (op.code == "frame.restore") {
          if (!stage) {
            fail();
            return;
          }
          stage = 0;
        } else if (op.code == "return" && stage) {
          fail();
          return;
        } else if (stackLoad(op.code) || stackStore(op.code) ||
                   op.stackOperand >= 0) {
          if (stage != 2) {
            fail();
            return;
          }
          op.frameOffset = op.displacement - 8;
        } else if (stage) {
          auto frameRegister = [](const Str &v) {
            return v == "esp" || v == "ebp" || v == "rsp" || v == "rbp";
          };
          if (!frameRegister(op.dest) &&
              !std::any_of(op.args.begin(), op.args.end(), frameRegister))
            continue;
          fail();
          return;
        }
      }
      for (int next : succ[b])
        if (next < (int)blocks.size()) {
          if (entry[next] >= 0 && entry[next] != stage) {
            issue(blocks[next].va, "Inconsistent AMD64 frame at join");
            return;
          }
          if (entry[next] < 0) {
            entry[next] = stage;
            pending.push_back(next);
          }
        }
    }
  }
  void promoteStack() {
    int n = blocks.size();
    Vec<std::optional<int>> entry(n);
    entry[0] = 0;
    Vec<int> pending{0};
    bool hasStack = false;
    for (int i = 0; i < n; i++)
      if (dom.visited[i])
        for (auto &op : blocks[i].ops)
          hasStack |= op.code == "stack.adjust" || stackStore(op.code) ||
                      stackLoad(op.code);
    if (!hasStack)
      return;
    for (int i = 0; i < n; i++)
      if (dom.visited[i])
        for (auto &op : blocks[i].ops)
          if (op.code == "opaque") {
            issue(op.address,
                  "Stack promotion requires a closed leaf with known effects");
            return;
          }
    while (!pending.empty()) {
      int b = pending.back();
      pending.pop_back();
      int depth = *entry[b];
      for (auto &op : blocks[b].ops) {
        if (op.code == "stack.adjust") {
          depth += op.displacement;
          if (depth > 0 || depth < -65536) {
            issue(op.address, "Stack adjustment exceeds local frame");
            return;
          }
        }
        if (stackLoad(op.code) || stackStore(op.code)) {
          const int bytes = op.valueBits / 8;
          const int64_t off = int64_t(depth) + op.displacement;
          if (off < depth || off > -bytes || off % bytes) {
            issue(op.address, "Access outside an aligned bounded local slot");
            return;
          }
          op.frameOffset = static_cast<int>(off);
        }
        if (op.code == "return" && depth != 0) {
          issue(op.address, "Return has unbalanced stack depth");
          return;
        }
      }
      for (int to : succ[b])
        if (to < n) {
          if (entry[to] && *entry[to] != depth) {
            issue(blocks[to].va, "Inconsistent stack depth at join");
            return;
          }
          if (!entry[to]) {
            entry[to] = depth;
            pending.push_back(to);
          }
        }
    }
  }
  // A byte write preserves the other bits of the physical register. Drop
  // that dependency only if no reachable full-register read can observe
  // those bits before the next full write. Byte operations still read their
  // explicit low-byte sources and consume ordinary reaching flag values.
  void constrainByteWrites() {
    auto partial = [](const Op &op) {
      return op.code == "setcc8" || op.code == "or8";
    };
    auto transfer = [&](const Op &op, Names &upper) {
      if (partial(op))
        return;
      if (!op.dest.empty())
        upper.erase(op.dest);
      for (const auto &arg : op.args)
        if (!immediate(arg))
          upper.insert(arg);
    };
    const int n = blocks.size();
    Vec<Names> in(n);
    auto after = [&](int b) {
      Names visible;
      for (int to : succ[b])
        if (to < n)
          visible.insert(in[to].begin(), in[to].end());
      return visible;
    };
    bool changed;
    do {
      changed = false;
      for (int b = n - 1; b >= 0; b--) {
        if (!dom.visited[b])
          continue;
        auto live = after(b);
        for (const auto &op : blocks[b].ops | std::views::reverse)
          transfer(op, live);
        changed |= in[b] != live;
        in[b] = std::move(live);
      }
    } while (changed);
    for (int b = 0; b < n; b++) {
      if (!dom.visited[b])
        continue;
      auto live = after(b);
      for (auto &op : blocks[b].ops | std::views::reverse) {
        if (partial(op) && !live.contains(op.dest)) {
          op.preserveUpper = false;
          if (op.code == "setcc8")
            op.args[0] = "#0";
        }
        transfer(op, live);
      }
    }
  }
  std::optional<U> uninitializedStackLoad() const {
    if (std::none_of(inputs.begin(), inputs.end(),
                     [](const Str &name) { return name.starts_with("stack_"); }))
      return {};
    for (size_t b = 0; b < blocks.size(); b++) {
      if (!dom.visited[b])
        continue;
      for (const auto &op : blocks[b].ops) {
        if (!op.frameOffset || stackStore(op.code) || op.code == "store.bytes")
          continue;
        Names seen;
        Vec<Str> pending;
        for (size_t k = 0; k < op.args.size(); k++)
          if (op.args[k].starts_with("stack_"))
            pending.push_back(uses.at(op.address)[k]);
        while (!pending.empty()) {
          auto id = pending.back();
          pending.pop_back();
          if (!seen.insert(id).second)
            continue;
          const auto &value = defs.at(index.at(id));
          if (value.op == "input")
            return op.address;
          if (value.op == "phi")
            for (const auto &operand : value.args)
              if (!immediate(operand))
                pending.push_back(operand);
        }
      }
    }
    // This protects incomplete lifts if a future memory operation does not
    // appear among the normalized loads above.
    return blocks.front().va;
  }
  void dataflow() {
    for (auto &b : blocks) {
      for (auto &op : b.ops) {
        auto reads = [&](const Vec<Str> &list) {
          for (const auto &r : list)
            if (!immediate(r)) {
              variables.insert(r);
              if (!b.kill.contains(r))
                b.gen.insert(r);
            }
        };
        reads(op.args);
        if (op.packedFlags) // can keep some of the old flags
          reads(op.packedFlags->args);
        for (auto &w : writes(op)) {
          variables.insert(w);
          b.kill.insert(w);
          b.last[w] = w + "_" + std::to_string(op.address);
        }
      }
    }
    bool changed = true;
    int n = blocks.size();
    while (changed) {
      changed = false;
      for (int i = n - 1; i >= 0; i--) {
        if (!dom.visited[i])
          continue;
        auto &b = blocks[i];
        Names out = b.exits, in = b.gen;
        for (int to : succ[i])
          if (to < n)
            out.insert(blocks[to].liveIn.begin(), blocks[to].liveIn.end());
        for (auto &v : out)
          if (!b.kill.contains(v))
            in.insert(v);
        if (in != b.liveIn || out != b.liveOut) {
          b.liveIn = in;
          b.liveOut = out;
          changed = true;
        }
      }
    }
    inputs = blocks[0].liveIn;
    Vec<Str> escaping;
    for (auto &r : inputs)
      definition("in_" + r, "input", r, blocks[0].va);
    for (int i = 0; i < n; i++) {
      if (!dom.visited[i])
        continue;
      auto &b = blocks[i];
      Versions env;
      for (auto &r : b.liveIn) {
        env[r] = before(i, r);
        if (!join(i))
          continue;
        Vec<Str> args, from;
        if (!i) {
          args.push_back("in_" + r);
          from.push_back("entry");
        }
        for (int p : pred[i])
          if (dom.visited[p]) {
            args.push_back(after(p, r));
            from.push_back([addr(blocks[p].va) UTF8String]);
          }
        definition(phi(i, r), "phi", r, b.va, args, from);
      }
      for (auto &op : b.ops) {
        Vec<Str> args;
        for (auto &arg : op.args)
          args.push_back(immediate(arg) ? arg : env.at(arg));
        uses[op.address] = args;
        for (const auto &effect : effects(op)) {
          Vec<Str> sources;
          for (const auto &source : effect.args)
            sources.push_back(immediate(source) ? source : env.at(source));
          Str id = effect.dest + "_" + std::to_string(op.address);
          definition(id, effect.code, effect.dest, op.address, sources, {},
                     effect.bits);
          defs.back().tree = effect.tree;
        }
        for (const auto &r : writes(op))
          env[r] = r + "_" + std::to_string(op.address);
      }
      for (const auto &r : b.exits)
        escaping.push_back(env.at(r));
    }
    // Sparse monotone lattice. Each value can change at most twice.
    Vec<Vec<size_t>> users(defs.size());
    for (size_t i = 0; i < defs.size(); i++)
      for (auto &arg : defs[i].args)
        if (!immediate(arg))
          users.at(index.at(arg)).push_back(i);
    Vec<size_t> queue;
    for (size_t i = 0; i < defs.size(); i++)
      queue.push_back(i);
    while (!queue.empty()) {
      auto i = queue.back();
      queue.pop_back();
      auto &d = defs[i];
      // A clobbered value has no operands to wait for. Leaving it at bottom
      // would let a phi ignore it and keep the other path's constant.
      const bool opaque = unknownValue(d.op);
      auto state = opaque ? Definition::unknown : Definition::bottom;
      U value = 0;
      Vec<U> args;
      for (auto &s : d.args) {
        if (opaque)
          break;
        auto st = Definition::constant;
        U v = 0;
        if (immediate(s))
          v = std::stoull(s.substr(1));
        else {
          const auto &operand = defs.at(index.at(s));
          st = operand.state;
          v = operand.value;
        }
        if (st == Definition::unknown) {
          state = st;
          break;
        }
        if (st == Definition::bottom) {
          if (d.op == "phi")
            continue;
          state = st;
          break;
        }
        if (d.op == "phi" && state == Definition::constant && v != value) {
          state = Definition::unknown;
          break;
        }
        value = truncate(v, d.operationBits);
        args.push_back(value);
        state = Definition::constant;
      }
      if ((d.op == "select" || d.op == "setcc8") && state == Definition::constant)
        state = Definition::unknown;
      if (state == Definition::constant && args.size() == 2 && d.op != "phi") {
        auto a = args[0], b = args[1];
        if (d.op == "add" || d.op == "frame.add32")
          value = a + b;
        else if (d.op == "sub")
          value = a - b;
        else if (d.op == "mul")
          value = a * b;
        else if (d.op == "xor")
          value = a ^ b;
        else if (d.op == "or")
          value = a | b;
        else if (d.op == "or.low8")
          value = (a | b) & 0xff;
        else if (d.op == "or8")
          value = a | (b & 0xff);
        else if (d.op == "extract.byte")
          value = (a >> b) & 0xff;
        else if (d.op == "and")
          value = a & b;
        else if (d.op == "shl")
          value = a << b;
        else if (d.op == "shr")
          value = a >> b;
        else if (d.op == "ashr") {
          auto sign = signBit(d.operationBits);
          value = ((a ^ sign) >> b) - (sign >> b);
        }
      }
      if (state == Definition::constant && (d.op.ends_with(".lsl") || d.op.ends_with(".lsr"))) {
        const U shifted = d.op.ends_with(".lsl") ? args[1] << args[2] : args[1] >> args[2];
        const Str base = d.op.substr(0, d.op.size() - 4);
        if (base == "add") value = args[0] + shifted;
        else if (base == "sub") value = args[0] - shifted;
        else if (base == "and") value = args[0] & shifted;
        else if (base == "or") value = args[0] | shifted;
        else if (base == "xor") value = args[0] ^ shifted;
        else state = Definition::unknown;
      }
      if (state == Definition::constant && (d.op.ends_with(".sxtw") || d.op.ends_with(".uxtw"))) {
        U offset = truncate(args[1], 32);
        if (d.op.ends_with(".sxtw"))
          offset = (offset ^ signBit(32)) - signBit(32);
        offset <<= args[2];
        value = d.op.starts_with("add.") ? args[0] + offset : args[0] - offset;
      }
      if (state == Definition::constant && d.op == "extract.unsigned")
        value = truncate(args[0] >> args[1], static_cast<unsigned>(args[2]));
      if (state == Definition::constant && (d.op == "umaddl" || d.op == "umsubl")) {
        const U product = truncate(args[0], 32) * truncate(args[1], 32);
        value = d.op == "umaddl" ? args[2] + product : args[2] - product;
      }
      if (state == Definition::constant && extension(d.op)) {
        auto sign = signBit(extensionBits(d.op));
        value &= sign * 2 - 1;
        if (d.op.starts_with("s"))
          value = (value ^ sign) - sign;
      }
      if (state == Definition::constant &&
          (d.op == "address.low32" || d.op == "address.u64"))
        value = args[0] + args[1] * args[2] + args[3];
      if (state == Definition::constant && d.op == "assemble.bytes") {
        value = 0;
        for (unsigned byte = 0; byte < args.size(); byte++)
          value |= (args[byte] & 0xff) << (8 * byte);
      }
      if (state == Definition::constant && d.op == "insert16")
        value = (args[0] & ~(U{0xffff} << args[2])) | (args[1] << args[2]);
      if (state == Definition::constant && wideArithmetic(d.op)) {
        const auto result = foldWide(d.op, args, d.operationBits);
        state = result ? Definition::constant : Definition::unknown;
        value = result.value_or(0);
      }
      if (state == Definition::constant && d.tree) {
        const auto result = exact::evaluate(*d.tree, args);
        state = result ? Definition::constant : Definition::unknown;
        value = result.value_or(0);
      }
      value = truncate(value, d.operationBits);
      if (d.state != state ||
          (state == Definition::constant && d.value != value)) {
        d.state = state;
        d.value = value;
        queue.insert(queue.end(), users[i].begin(), users[i].end());
      }
    }
    Vec<Str> needed = std::move(escaping);
    for (const auto &b : blocks)
      for (const auto &op : b.ops)
        if (op.code == "return" || op.code == "branch" || op.observed) {
          const auto &args = uses[op.address];
          needed.insert(needed.end(), args.begin(), args.end());
        }
    while (!needed.empty()) {
      auto id = needed.back();
      needed.pop_back();
      if (immediate(id))
        continue;
      auto &d = defs.at(index.at(id));
      if (d.used)
        continue;
      d.used = true;
      needed.insert(needed.end(), d.args.begin(), d.args.end());
    }
  }
};
// A pair instruction can have two different fields at the same address.
// Access objects remain stable from layout inference through printing.
using FieldNames = std::map<const besteffort::Access *, NSDictionary *>;
struct Printer {
  const Program &p;
  NSMutableArray *lines = array();
  Set emitted;
  std::set<U> shown; // Best effort: instructions with their own line.
  int indent = 0;
  FieldNames fields;
  // Why a best-effort line is unverified: its own operation, or the nearest
  // unknown value that it depends on. `from` is the value the line shows.
  Str why(U va, const Str &ir, const Str &from) const {
    auto at = [&](U a) { return Str([addr(p.shownAt(a)) UTF8String]); };
    auto find = [&](U a) -> const Op * {
      for (const auto &b : p.blocks)
        for (const auto &op : b.ops)
          if (op.address == a)
            return &op;
      return nullptr;
    };
    if (ir == "unreached") return "No known path through this function reaches this code.";
    if (ir == "unresolved") return "GHOST does not know where execution continues.";
    if (ir == "unknown.low") return "Only the low part of this register is kept across the call.";
    if (ir == "unknown.flags") return "GHOST does not model the exact flags of this instruction.";
    const Op *op = find(va);
    if (!op) return "GHOST could not verify this line.";
    if (!op->statement.empty() && from.empty()) {
      if (op->code == "leave.undecoded") return "These bytes do not decode as an instruction. The rest of this path is unknown.";
      if (op->code == "leave.trap") return "Execution stops here. What the system does next is unknown.";
      if (op->code == "leave.return") return "The returned value is not resolved.";
      if (op->code == "leave.jump")
        return op->statement.find("leaves this function") != Str::npos
                   ? "This jump leaves the function. GHOST does not describe what happens there."
                   : "The target of this jump is not resolved.";
      if (op->code == "unknown.call") return "GHOST does not know what the called function does or returns.";
      if (op->code == "unknown.clobber") return "GHOST does not know what this instruction changes, so every register is unknown after it.";
      if (op->authenticates && !op->unknownWrites.empty()) return "GHOST does not verify pointer signing, so the result is unknown.";
      if (op->unknownWrites.empty()) return "GHOST does not model the effect of this instruction.";
      return "GHOST does not model this instruction, so its result is unknown.";
    }
    if (ir == "branch" && !op->predicateText.empty() && !op->exactPredicate) return "GHOST does not model this condition exactly.";
    if (ir == "unknown.write") return "GHOST does not model this instruction, so its result is unknown.";
    Vec<Str> pending;
    if (!from.empty())
      pending.push_back(from);
    else if (const auto it = p.uses.find(va); it != p.uses.end())
      pending = it->second;
    Names seen;
    for (size_t k = 0; k < pending.size(); k++) {
      const Str id = pending[k];
      if (id.empty() || immediate(id) || !seen.insert(id).second)
        continue;
      const auto &d = p.defs.at(p.index.at(id));
      if (d.trust != trustUnverified)
        continue;
      const Str name = d.var == "mem" ? "the loaded value"
          : d.var == "flags" || d.var.starts_with("cmp_") ? "the flags" : d.var;
      if (d.conflict)
        return "The tracked " + name + " disagrees with the unwind information at " + at(d.va) + ".";
      if (d.op.starts_with("unknown.")) {
        const Op *source = find(d.va);
        return "Depends on " + name +
               (source && source->code == "unknown.call" ? ", which the call at " + at(d.va) + " may change."
                : (name == "the flags" ? ", which are" : ", which is") + Str(" unknown after ") + at(d.va) + ".");
      }
      pending.insert(pending.end(), d.args.begin(), d.args.end());
      if (const auto it = p.loads.find(id); it != p.loads.end()) {
        pending.push_back(it->second.value);
        pending.insert(pending.end(), it->second.overlaps.begin(), it->second.overlaps.end());
      }
    }
    if (ir == "branch") return "The target of this branch is not resolved.";
    return "GHOST could not verify a value this line uses.";
  }
  void line(U va, Str text, Str ir, unsigned trust = trustModeled, const Str &from = "") {
    NSDictionary *row = @{
      @"address" : addr(p.shownAt(va)),
      @"text" : ns(Str(indent * 2, ' ') + text),
      @"ir" : ns(ir)
    };
    if (p.bestEffort) {
      NSMutableDictionary *labeled = [row mutableCopy];
      labeled[@"confidence"] = trust == trustModeled ? @"modeled"
          : trust == trustInferred ? @"inferred" : @"unverified";
      if (ir == "leave.jump" && p.callSites.contains(va))
        labeled[@"extraState"] = callerDetails(p.callSites.at(va));
      if (trust == trustUnverified)
        labeled[@"why"] = ns(why(va, ir, from));
      row = labeled;
    }
    [lines addObject:row];
  }
  // Trust in the condition of a branch. Printing it accounts for the branch.
  unsigned test(const Op &op) {
    if (!p.bestEffort)
      return trustModeled;
    shown.insert(op.address);
    if (!op.predicateText.empty() && !op.exactPredicate)
      return trustUnverified;
    unsigned trust = trustModeled;
    for (const auto &id : p.uses.at(op.address))
      if (!immediate(id))
        trust = std::max(trust, p.defs.at(p.index.at(id)).trust);
    return trust;
  }
  // Offsets print as signed numbers in best-effort output only. The value is
  // the same modulo the operation width.
  static std::optional<U> negativeOffset(const Str &arg, unsigned bits) {
    if (!immediate(arg))
      return {};
    const U magnitude = truncate(U{0} - std::stoull(arg.substr(1)), bits);
    if (!magnitude || magnitude > (U{1} << 30))
      return {};
    return magnitude;
  }
  static Str addressText(const Effect &e) {
    Str text = immediate(e.args[0]) && e.args[0] == "#0" ? "" : cValue(e.args[0], e.bits);
    if (e.args[1] != "#0")
      text += (text.empty() ? "" : " + ") + cValue(e.args[1], e.bits) +
              (e.args[2] == "#1" ? "" : " * " + e.args[2].substr(1));
    const auto below = negativeOffset(e.args[3], e.bits);
    if (text.empty())
      return cValue(e.args[3], e.bits);
    return below ? text + " - " + std::to_string(*below)
           : e.args[3] == "#0" ? text : text + " + " + e.args[3].substr(1);
  }
  void statements(int i) {
    for (auto &op : p.blocks[i].ops) {
      if (op.code == "memory.access") {
        memory(op);
        continue;
      }
      if (!op.statement.empty()) {
        if (op.exactFirst)
          for (const auto &effect : op.exact)
            assign(op, effect, 64);
        line(op.address, op.statement, op.code,
             p.restored.contains("x30_" + std::to_string(op.address)) ? trustInferred : trustUnverified);
        shown.insert(op.address);
        if (auto call = p.callDetails.find(op.address); call != p.callDetails.end()) {
          NSMutableDictionary *row = [lines.lastObject mutableCopy];
          row[@"call"] = call->second;
          lines[lines.count - 1] = row;
        }
        for (const auto &r : op.lowWrites)
          if (p.read.contains(r + "_" + std::to_string(op.address)))
            line(op.address, r + " = __low" + std::to_string(op.valueBits) + "(" + r +
                 "); /* only the low " + std::to_string(op.valueBits) +
                 " bits are kept across the call, by convention */", "unknown.low", trustUnverified);
        if (!op.exactFirst)
          for (const auto &effect : op.exact)
            assign(op, effect, 64);
        continue;
      }
      const auto bits = op.valueBits;
      const auto suffix = bits == 64 ? ".u64" : ".u32";
      if (op.code == "return") {
        Str v = op.args.front();
        const auto &defs = p.uses.at(op.address);
        const auto &d = p.defs.at(p.index.at(defs[0]));
        if (d.state == Definition::constant)
          v = bits == 64 ? cLiteral(d.value, bits) : std::to_string(d.value);
        const bool extra = p.callerState.active();
        const auto possible = p.secondResults.find(op.address);
        const bool second = possible != p.secondResults.end();
        line(op.address, "return " + v + ";" +
             (second ? " /* possible second result in " + possible->second + " */" : "") +
             (extra ? " /* " + callerText(p.callerState) + " */" : "") +
             (p.bestEffort && !op.reason.empty() ? " /* " + op.reason + " */" : ""),
             Str("return") + suffix, extra || second ? std::max<unsigned>(trustInferred, d.trust) : d.trust, d.id);
        shown.insert(op.address);
        continue;
      }
      if (op.code == "div" || op.code == "idiv") {
        const auto &id = "rax_" + std::to_string(op.address);
        const auto &d = p.defs.at(p.index.at(id));
        line(op.address, "if (" + WideText{bits, op.exact[0].args}.fault(op.code == "idiv", dividend(d)) +
             ") raise_divide_error();", "divide.check", d.trust, d.id);
        shown.insert(p.shownAt(op.address));
      }
      for (const auto &effect : effects(op))
        assign(op, effect, bits);
    }
    if (const auto &b = p.blocks[i];
        !b.trailer.empty() && b.ops.back().code != "branch.open")
      line(b.ops.back().address, b.trailer, "unresolved", trustUnverified);
  }
  // Ordinary loads and stores. The label is about the translation: a loaded
  // value counts like a function input unless the slot is known to hold
  // something less certain.
  void memory(const Op &op) {
    shown.insert(p.shownAt(op.address));
    if (op.exactFirst)
      for (const auto &effect : op.exact)
        assign(op, effect, 64);
    for (const auto &access : op.accesses) {
      unsigned trust = trustModeled;
      Str from;
      const auto &ids = p.uses.at(op.address);
      for (const auto &r : access.reads())
        trust = std::max(trust, p.defs.at(p.index.at(
            ids[std::find(op.args.begin(), op.args.end(), r) - op.args.begin()])).trust);
      const Program::Loaded *loaded = nullptr;
      if (!access.store && !access.value.empty()) {
        const Str id = access.value + "_" + std::to_string(op.address);
        from = id;
        trust = p.defs.at(p.index.at(id)).trust;
        if (const auto it = p.loads.find(id); it != p.loads.end())
          loaded = &it->second;
      }
      Str text = access.text();
      if (loaded && !loaded->value.empty()) {
        const Str &value = loaded->value;
        text += value.starts_with("in_")
                    ? " /* entry value of " + value.substr(3) + ", stored"
                : immediate(value) ? " /* " + value.substr(1) + ", stored"
                                   : " /* value stored";
        text += " at " + Str([addr(p.shownAt(loaded->storedAt)) UTF8String]) + (loaded->inferred ? ", inferred */" : " */");
      }
      line(op.address, text, access.store ? "memory.store" : "memory.load", trust, from);
      if (const auto it = fields.find(&access); it != fields.end()) {
        NSDictionary *original = lines.lastObject;
        NSMutableDictionary *row = [original mutableCopy];
        row[@"original"] = original;
        row[@"field"] = it->second;
        row[@"text"] = ns(Str(indent * 2, ' ') + access.text([it->second[@"expression"] UTF8String]));
        if (trust != trustUnverified) row[@"confidence"] = @"inferred";
        lines[lines.count - 1] = row;
      }
      const auto slot = access.store ? p.storeSlots.find(op.address) : p.storeSlots.end();
      const std::optional<int64_t> at = loaded ? loaded->slot
          : slot != p.storeSlots.end() && slot->second ? std::optional(*slot->second + access.at.offset) : std::nullopt;
      if (!at)
        continue;
      NSMutableDictionary *row = [lines.lastObject mutableCopy];
      NSMutableDictionary *details = [@{@"slot" : @(*at), @"bytes" : @(access.bytes)} mutableCopy];
      if (loaded && !loaded->value.empty()) {
        details[@"storedAt"] = addr(p.shownAt(loaded->storedAt));
        details[@"value"] = ns(immediate(loaded->value) ? loaded->value.substr(1) : loaded->value);
        details[@"confidence"] = loaded->inferred ? @"inferred" : @"modeled";
      }
      row[@"stack"] = details;
      lines[lines.count - 1] = row;
    }
    if (!op.exactFirst)
      for (const auto &effect : op.exact)
        assign(op, effect, 64);
  }
  // Compilers clear or sign-extend the high half before a division.
  Dividend dividend(const Definition &d) const {
    if (d.args.size() != 3 || immediate(d.args[0]))
      return Dividend::any;
    const auto &high = p.defs.at(p.index.at(d.args[0]));
    if (high.state == Definition::constant && !truncate(high.value, d.operationBits))
      return Dividend::zero;
    return high.op == "ashr" && high.operationBits == d.operationBits && high.args[0] == d.args[1] &&
                   high.args[1] == "#" + std::to_string(d.operationBits - 1)
               ? Dividend::sign : Dividend::any;
  }
  void assign(const Op &op, Effect effect, unsigned bits) {
    const auto suffix = bits == 64 ? ".u64" : ".u32";
    const auto &d = p.defs.at(p.index.at(
        effect.dest + "_" + std::to_string(op.address)));
    // A printed statement always shows its exact part too.
    if (!d.used && op.statement.empty() && op.accesses.empty())
      return;
    shown.insert(p.shownAt(op.address));
    const Str opcode = effect.code;
    if (p.bestEffort && (opcode == "add" || opcode == "sub") && effect.args.size() == 2)
      if (const auto below = negativeOffset(effect.args[1], effect.bits)) {
        effect.code = opcode == "add" ? "sub" : "add";
        effect.args[1] = "#" + std::to_string(*below);
      }
    if (opcode == "unknown.write") {
      line(op.address, effect.dest + " = __unknown(); /* written by the branch below */", opcode, trustUnverified);
      return;
    }
    if (opcode == "unknown.flags") {
      Str sources;
      for (const auto &source : effect.args)
        sources += (sources.empty() ? "" : ", ") +
                   (negativeOffset(source, bits)
                        ? "-" + std::to_string(*negativeOffset(source, bits))
                        : cValue(source, bits));
      line(op.address, "flags = __flags_" + (op.code.starts_with("integer-") ? op.code.substr(8) : op.code) + "(" + sources + ");",
           opcode, trustUnverified);
      return;
    }
    auto arg = [&](size_t i) { return cValue(effect.args[i], effect.bits); };
    Str expression = arg(0);
    const auto tree = integerExpression(effect);
    if (d.state == Definition::constant)
      expression = cLiteral(d.value, bits);
    else if (p.bestEffort && opcode.starts_with("address."))
      expression = addressText(effect);
    else if (p.bestEffort && bits == 64 && (effect.code == "add" || effect.code == "sub") &&
             effect.args.size() == 2 && !immediate(effect.args[0])) {
      // Every variable is 64 bits wide here, so no cast is needed.
      const auto &by = effect.args[1];
      expression = effect.args[0] + " " + binary(effect.code) + " " + (immediate(by) ? by.substr(1) : by);
    }
    else if (effect.tree)
      expression = exact::text(*effect.tree, effect.args, op.conditional ? condition(op) : "");
    else if (wideArithmetic(opcode))
      expression = WideText{effect.bits, effect.args}.text(opcode, dividend(d));
    else if (opcode.starts_with("xmm."))
      expression = besteffort::xmm::text(effect);
    else if (opcode.starts_with("neon."))
      expression = op.vectorExpression;
    else if (opcode == "vector.xor")
      expression = arg(0) + " ^ " + arg(1);
    else if (tree)
      expression = tree->render(effect);
    else if (opcode == "select")
      expression = condition(op) + " ? " + arg(0) + " : " + arg(1);
    else if (opcode == "setcc8")
      expression = "(" + arg(0) + " & ~" + cLiteral(0xff, bits) +
                   ") | (" + condition(op) + " ? 1u : 0u)";
    else if (opcode == "or8")
      expression = arg(0) + " | " + widthCast(arg(1), 8);
    else if (opcode == "or.low8")
      expression = widthCast(arg(0) + " | " + arg(1), 8);
    else if (opcode == "extract.byte")
      expression = widthCast("(" + widthCast(arg(0), bits) + " >> " + arg(1) + ")", 8);
    else if (opcode == "assemble.bytes") {
      expression = widthCast(arg(0), bits);
      for (unsigned byte = 1; byte < effect.args.size(); byte++)
        expression += " | (" + widthCast(arg(byte), bits) + " << " +
                      std::to_string(8 * byte) + ")";
    }
    else if (extension(opcode)) {
      const auto sign = signBit(extensionBits(opcode));
      expression =
          "(" + expression + " & " + cLiteral(sign * 2 - 1, bits) + ")";
      if (opcode.starts_with("s"))
        expression = "((" + expression + " ^ " + cLiteral(sign, bits) +
                     ") - " + cLiteral(sign, bits) + ")";
    } else if (opcode == "address.low32" || opcode == "address.u64")
      expression =
          arg(0) + " + " + arg(1) + " * " + arg(2) + " + " + arg(3);
    else if (opcode == "insert16")
      expression = "(" + arg(0) + " & ~(" + cLiteral(0xffff, bits) +
                   " << " + arg(2) + ")) | (" + arg(1) + " << " + arg(2) +
                   ")";
    else if (opcode == "ashr") {
      const auto sign = cLiteral(signBit(bits), bits);
      expression = "((" + widthCast(arg(0), bits) + " ^ " + sign +
                   ") >> " + arg(1) + ") - (" + sign + " >> " + arg(1) + ")";
    } else if (effect.args.size() == 2)
      expression = (opcode == "shr" ? widthCast(arg(0), bits) : expression) +
                   " " + binary(opcode) + " " + arg(1);
    if (p.wide && bits == 32 && !effect.tree)
      expression = widthCast(expression, bits);
    line(op.address, effect.dest + " = " + expression + ";", opcode + suffix, d.trust, d.id);
    if (tree && !p.bestEffort) {
      NSMutableDictionary *statement = [lines.lastObject mutableCopy];
      statement[@"expressionDefinition"] = ns(d.id);
      statement[@"expressionBits"] = @(tree->bits);
      lines[lines.count - 1] = statement;
    }
    // The stack pointer always says where it is, or that this is unknown.
    const bool pointer = effect.dest == "sp" || effect.dest == "rsp";
    if (p.bestEffort && (pointer || d.stack == Definition::atOffset)) {
      NSMutableDictionary *row = [lines.lastObject mutableCopy];
      row[@"stackOffset"] = d.stack == Definition::atOffset ? @(d.stackOffset) : NSNull.null;
      if (d.stack != Definition::atOffset && !d.stackReason.empty())
        row[@"stackOffsetReason"] = ns(d.stackReason);
      lines[lines.count - 1] = row;
    }
  }
  bool region(int i, int stop) {
    int n = p.blocks.size();
    while (i != stop && i != n) {
      if (i < 0 || emitted[i])
        return false;
      emitted.set(i);
      auto &b = p.blocks[i];
      auto &op = b.ops.back();
      if (auto loop = p.loops.find(i); loop != p.loops.end()) {
        if (op.code != "branch")
          return false;
        bool taken = loop->second[b.taken], fall = loop->second[b.fall];
        if (taken == fall)
          return false;
        int body = taken ? b.taken : b.fall, exit = taken ? b.fall : b.taken;
        auto pred = condition(op);
        if (body == i) {
          line(b.va, "do {", "loop");
          indent++;
          statements(i);
          indent--;
          line(op.address,
               "} while (" + (taken ? pred : "!(" + pred + ")") + ");", "loop", test(op));
        } else {
          line(b.va, "while (1) {", "loop");
          indent++;
          statements(i);
          line(op.address,
               "if (" + (taken ? "!(" + pred + ")" : pred) + ") break;",
               "branch", test(op));
          if (!region(body, i))
            return false;
          indent--;
          line(op.address, "}", "loop");
        }
        i = exit;
        continue;
      }
      if (op.code == "branch.open")
        return false;
      statements(i);
      if (op.code == "return")
        return true;
      if (op.code == "branch") {
        if (b.taken == b.fall) {
          i = b.fall;
          continue;
        }
        int merge = p.post.parent[i];
        if (merge < 0)
          return false;
        // A successor equal to the immediate postdominator is an empty arm.
        // Keep the original predicate (or its logical negation) and emit
        // the other arm exactly once before resuming at the common join.
        if (b.taken == merge || b.fall == merge) {
          const bool negate = b.taken == merge;
          auto predicate = condition(op);
          line(op.address, "if (" + (negate ? "!(" + predicate + ")" : predicate) + ") {", "branch", test(op));
          ++indent;
          if (!region(negate ? b.fall : b.taken, merge))
            return false;
          --indent;
          line(op.address, "}", "branch");
          i = merge;
          continue;
        }
        line(op.address, "if (" + condition(op) + ") {", "branch", test(op));
        indent++;
        if (!region(b.taken, merge))
          return false;
        indent--;
        line(op.address, "} else {", "branch");
        indent++;
        if (!region(b.fall, merge))
          return false;
        indent--;
        line(op.address, "}", "branch");
        i = merge;
      } else {
        if (p.succ[i].size() != 1)
          return false;
        i = p.succ[i][0];
      }
    }
    return true;
  }
  bool leaves(const Op &op) const {
    return op.code.starts_with("leave.") || op.noReturn || p.tailTargets.contains(op.address);
  }
  void flat() {
    for (int i = 0; i < (int)p.blocks.size(); i++)
      if (p.dom.visited[i]) {
        auto &b = p.blocks[i];
        auto &op = b.ops.back();
        line(b.va, "block_" + std::to_string(i) + ":", "label");
        statements(i);
        if (op.code == "branch.open")
          line(op.address,
               "if (" + condition(op) + ") " +
                   (b.taken < 0 ? "__leave_function(); /* target unresolved */"
                                : "goto block_" + std::to_string(b.taken) + ";"),
               "branch", std::max(test(op), b.taken < 0 ? trustUnverified + 0u : 0u));
        if (op.code == "branch.open" && !b.trailer.empty())
          line(op.address, b.trailer, "unresolved", trustUnverified);
        if (op.code == "branch")
          line(op.address,
               "if (" + condition(op) + ") goto block_" +
                   std::to_string(b.taken) + ";",
               "branch", test(op));
        const int next = op.code == "jump" ? b.taken : b.fall;
        if (op.code != "return" && !(p.bestEffort && (next < 0 || leaves(op)))) {
          if (op.code == "jump")
            shown.insert(op.address);
          line(op.address,
               "goto block_" +
                   std::to_string(next) + ";",
               "jump");
        }
      }
  }
  void prologue() {
    for (auto &r : p.variables)
      line(p.blocks[0].va,
           "uint" + std::to_string(p.width(r)) + "_t " + r +
               (p.inputs.contains(r) ? " = in_" + r : "") + ";",
           "variable");
  }
};
// A single-block forwarding wrapper can change argument registers, but
// must leave the caller's stack, link and saved registers intact.
static bool tailWrapper(const Image &m, const Ins *first, const Ins *jump, bool arm,
                        const besteffort::Convention &abi) {
  if (!abi.known() || m.format != "Mach-O 64" || !jump->direct || jump->needsRelocation ||
      jump->mnemonic != (arm ? "b" : "jmp") || !m.starts.contains(first->va) ||
      jump->target == first->va)
    return false;
  const auto stub = m.importStubs.find(jump->target);
  if (!m.starts.contains(jump->target) && (stub == m.importStubs.end() || stub->second.empty()))
    return false;
  const Ins *stop = jump;
  if (!arm && jump - first >= 3 && first->mnemonic == "push" && first->operands == "rbp" &&
      first[1].mnemonic == "mov" && first[1].operands == "rbp, rsp" &&
      jump[-1].mnemonic == "pop" && jump[-1].operands == "rbp") {
    first += 2;
    --stop;
  }
  for (; first != stop; ++first) {
    if (first->needsRelocation) return false;
    const auto parts = besteffort::splitOperands(first->operands);
    auto argument = [&](const Str &reg) {
      const auto name = besteffort::carrier(reg, arm).name;
      return besteffort::registerBits(reg, arm) >= 32 &&
             std::find(abi.integers.begin(), abi.integers.end(), name) != abi.integers.end();
    };
    if (first->mnemonic == "mov") {
      if (parts.size() != 2 || !argument(parts[0]) ||
          !(argument(parts[1]) || besteffort::integerText(parts[1]))) return false;
    } else if (first->mnemonic == (arm ? "mul" : "imul")) {
      // The one-operand x86 form also overwrites implicit registers.
      if (parts.size() != (arm ? 3 : 2) || !std::all_of(parts.begin(), parts.end(), argument)) return false;
    } else return false;
  }
  return true;
}

// A partial table is useful for navigation, but cannot close the CFG. Only
// close the graph when every reachable register dispatch passes the same
// checks, including entries from the other tables. Commit them together.
static void checkDispatch(Program &q, const Image &m, std::span<const Ins> code,
                             const Vec<Ins> &image) {
  if (m.format != "Mach-O 64" || m.relocatable) return;
  Vec<int> jumps;
  std::set<U> targets;
  for (int b = 0; b < (int)q.blocks.size(); ++b) {
    const auto &end = *q.blocks[b].terminal;
    if (!q.beforeNoReturn[b] || end.flow != "jump" || !end.indirectOperand) continue;
    if (q.succ[b].empty()) return;
    jumps.push_back(b);
    for (int to : q.succ[b]) {
      if (to >= (int)q.blocks.size()) return;
      targets.insert(q.blocks[to].va);
    }
  }
  if (jumps.empty()) return;
  std::set<U> starts;
  for (const auto &ins : code)
    if (ins.flow != "unknown") starts.insert(ins.va);
  for (const auto &ins : image)
    if (ins.direct && ins.target >= code.front().va && ins.target <= code.back().va)
      targets.insert(ins.target);
  const bool arm = m.arch == "arm64";
  struct Checked { int block; Str statement; Op *producer; Effect flags; };
  Vec<Checked> checked;
  for (int which : jumps) {
    const auto &block = q.blocks[which];
    const auto &op = block.ops.back();
    const Ins &jump = *block.terminal;
    if (op.code != "leave.jump" || op.address != jump.va || block.ops.size() < 4) return;
    const size_t index = &jump - code.data();
    const auto sw = recoverSwitch(m, code, index, starts);
    // Only signed four-byte slots here. The other ARM table form
    // uses unsigned bytes and a scaled target.
    if (!sw || (arm && code[index-2].mnemonic != "ldrsw")) return;
    auto bypass = [&](U va) { return va > sw->first && va < jump.va + jump.size; };
    if (m.hasEntry && bypass(m.entry)) return;
    if (auto it = m.starts.upper_bound(sw->first); it != m.starts.end() && bypass(it->first)) return;
    if (auto it = targets.upper_bound(sw->first); it != targets.end() && bypass(*it)) return;
    const U end = sw->table + sw->targets.size() * 4;
    auto inTable = [&](U va) { return va >= sw->table && va < end; };
    if (inTable(sw->fallback) || (sw->table < jump.va + jump.size && end > sw->first)) return;
    // recoverSwitch already rejects writable, overlapping and unbacked
    // sections. Require a readable mapping in a non-writable segment too.
    std::optional<U> fileOffset;
    for (const auto &s : m.sections)
      if (s.va <= sw->table && end - s.va <= std::min(s.size, s.fileSize))
        fileOffset = s.offset + (sw->table - s.va);
    if (!fileOffset) return;
    bool mapped = false;
    for (const auto &s : m.segments) {
      if (s.va >= end || (s.va <= sw->table && sw->table - s.va >= s.size)) continue;
      if (mapped || (s.permissions & 3) != 1 || s.va > sw->table ||
          end - s.va > std::min(s.size, s.fileSize) || *fileOffset != s.offset + (sw->table - s.va)) return;
      mapped = true;
    }
    if (!mapped) return;
    std::map<U, int> labels;
    for (int to : q.succ[which]) {
      labels[q.blocks[to].va] = to;
    }
    for (auto target : sw->targets)
      if (!target || bypass(*target) || !labels.contains(*target)) return;
    const auto &add = block.ops[block.ops.size()-2];
    if (add.code != "add" || add.dest != jump.operands || add.valueBits != 64) return;
    // The leave operation observes flags. On x86 they come from the
    // address addition, on ARM from the earlier SUBS guard.
    Op *producer = &q.blocks[which].ops[block.ops.size()-2];
    if (arm) {
      if (add.definesFlags || q.pred[which].size() != 1) return;
      auto &guard = q.blocks[q.pred[which].front()].ops;
      if (guard.size() < 2 || guard[guard.size()-2].address != sw->guard) return;
      producer = &guard[guard.size()-2];
    }
    const auto values = flagValues(*producer, arm);
    if (!producer->definesFlags || !values || values->defined() != flagAll) return;
    // The original table load and signed delta addition remain visible.
    // Dispatch on the final address, since the selector can be overwritten.
    Str text = "switch (" + jump.operands + ") {";
    for (auto [target, label] : labels)
      text += " case " + std::to_string(target) + "ull: goto block_" + std::to_string(label) + ";";
    checked.push_back({which, text + " default: __jump(); }", producer, packFlags(*values, flagAll, arm)});
  }
  for (auto &item : checked) {
    auto &block = q.blocks[item.block];
    block.ops.back().statement = std::move(item.statement);
    item.producer->packedFlags = std::move(item.flags);
    q.checkedDispatch.insert(block.terminal->va);
  }
}

// Copy of a partially modeled function in which every operation outside the
// model has explicit unknown results. It shares the block graph only.
void lowerForBestEffort(Program &q, const Image &m, const Vec<Ins> &image, const Ins *it, const Ins *end, bool arm,
                        const besteffort::Convention &abi) {
  const int n = q.blocks.size();
  const Ins *firstInstruction = it;
  std::map<U, const Ins *> at;
  q.bestEffort = q.wide = q.complete = true;
  q.diagnostics = array();
  q.loops.clear();
  auto safe = [](Str text) {
    for (char &c : text)
      if (!std::isalnum(static_cast<unsigned char>(c)))
        c = '_';
    return text;
  };
  auto source = [](const Ins &i) {
    const Str text = i.mnemonic == ".unknown" ? "undecoded bytes " + i.bytes
           : i.needsRelocation     ? i.mnemonic + " (operand needs relocation)"
           : i.operands.empty()    ? i.mnemonic
                                   : i.mnemonic + " " + i.operands;
    return besteffort::canFailAuthentication(i.mnemonic)
               ? text + "; can trap if authentication fails" : text;
  };
  auto join = [](const Vec<Str> &list) {
    Str text;
    for (const auto &s : list)
      text += (text.empty() ? "" : ", ") + s;
    return text;
  };
  // The memory operand of a split x86 operation becomes this variable. The
  // borrowed register name exists only while the operation is decoded.
  std::list<Ins> split;
  std::map<U, Str> borrowed;
  auto rename = [&](Op &op) {
    const auto it = borrowed.find(op.address);
    if (it == borrowed.end())
      return;
    auto one = [&](Str &r) { if (r == it->second) r = "mem"; };
    one(op.dest);
    for (auto &effect : op.exact) {
      one(effect.dest);
      for (auto &r : effect.args)
        one(r);
    }
    if (op.flagValues)
      for (auto &r : op.flagValues->args)
        one(r);
    for (auto *list : {&op.args, &op.unknownWrites})
      for (auto &r : *list)
        one(r);
    Str text, word;
    for (char c : op.statement + "\n") {
      if (std::isalnum(static_cast<unsigned char>(c)) || c == '_') {
        word += c;
        continue;
      }
      const bool same = word.starts_with(it->second) &&
                        (word.size() == it->second.size() ||
                         (word.size() == it->second.size() + 1 && Str("dwb").contains(word.back())));
      text += (same ? "mem" : word) + (c == '\n' ? "" : Str(1, c));
      word.clear();
    }
    op.statement = text;
  };
  auto unknownFlags = [](Vec<Str> &list) {
    if (std::find(list.begin(), list.end(), "flags") != list.end())
      list.insert(list.end(), {"cmp_l", "cmp_r"});
  };
  // Replace an operation by its checked register effects. An instruction
  // without them reads and writes every register the function mentions.
  auto intrinsic = [&](Op &op) {
    const auto &i = *at.at(op.address);
    const auto registers = besteffort::registerEffects(i, arm);
    Op next{op.address};
    next.observed = true;
    next.valueBits = 64;
    next.reason.clear();
    // Full vector registers only. A zero idiom does not read the previous value.
    const auto parts = besteffort::splitOperands(i.operands);
    auto vectorRegister = [&](const Str &part) -> Str {
      if (!arm)
        return part.starts_with("xmm") && besteffort::registerBits(part, false) == 128 ? part : Str{};
      if (!part.starts_with("v") || !part.ends_with(".16b")) return {};
      const auto reg = part.substr(0, part.size() - 4);
      return besteffort::carrier(reg, true).kind == besteffort::Carrier::value ? reg : Str{};
    };
    if (!i.needsRelocation && (parts.size() == 2 || parts.size() == 3)) {
      const auto dest = vectorRegister(parts.front());
      const auto src = vectorRegister(parts.back());
      const bool x86Xor = !arm && parts.size() == 2 &&
                           (i.mnemonic == "xorps" || i.mnemonic == "xorpd" || i.mnemonic == "pxor");
      const bool neonXor = arm && parts.size() == 3 && i.mnemonic == "eor";
      const auto left = neonXor ? vectorRegister(parts[1]) : dest;
      if (!dest.empty() && !src.empty() && !left.empty() && (neonXor || x86Xor)) {
        next.code = left == src ? "copy" : "vector.xor";
        next.args = left == src ? Vec<Str>{"#0"} : Vec<Str>{left, src};
      } else if (!dest.empty() && parts.size() == 2 &&
                 (arm ? i.mnemonic == "movi" && parts[1] == "#0"
                      : besteffort::fullXmmMove(i.mnemonic) && !src.empty())) {
        next.code = "copy";
        next.args = {arm ? "#0" : src};
      }
      if (!next.args.empty()) {
        next.dest = dest;
        next.observed = false;
        op = next;
        return;
      }
    }
    if (arm && !i.needsRelocation &&
        ((!m.file.big && i.mnemonic == "st1" && besteffort::neonLaneStore(parts, next)) ||
         besteffort::neonTransfer(i.mnemonic, parts, next))) {
      op = std::move(next);
      return;
    }
    // Ordinary loads and stores are described by their operands alone.
    if (const auto accesses = besteffort::memoryAccesses(i, arm, m.file.big);
        accesses && std::all_of(accesses->begin(), accesses->end(), [](const auto &a) { return a.typed; })) {
      next.code = "memory.access";
      next.accesses = *accesses;
      auto need = [&](const Str &r) {
        if (std::find(next.args.begin(), next.args.end(), r) == next.args.end())
          next.args.push_back(r);
      };
      for (const auto &access : next.accesses)
        for (const auto &r : access.reads())
          need(r);
      if (const auto update = besteffort::baseUpdate(i, arm)) {
        need(update->source);
        const bool down = update->delta < 0;
        next.exact.push_back({update->dest, down ? "sub" : "add",
                              {update->source, "#" + std::to_string(std::abs(update->delta))}, 64});
        next.exactFirst = update->first;
      }
      op = next;
      return;
    }
    if (!registers.known) {
      next.code = "unknown.clobber";
      next.unknownWrites = {"flags", "cmp_l", "cmp_r"};
      next.statement = "__" + safe(i.mnemonic) + "(); /* " + source(i) +
                       "; all registers, flags and memory are unknown after this */";
      op = next;
      return;
    }
    next.code = "unknown.intrinsic";
    next.args = registers.reads;
    next.authenticates = i.mnemonic.starts_with("pac") || i.mnemonic.starts_with("aut") ||
                         i.mnemonic.starts_with("xpac") || i.mnemonic == "bti";
    next.signsLink = arm && i.mnemonic.starts_with("pac") && registers.writes == Vec<Str>{"x30"} &&
                     registers.reads.size() > 1;
    if (arm && !i.afterPACM && (i.mnemonic == "paciasp" || i.mnemonic == "pacibsp" ||
                                i.mnemonic == "autiasp" || i.mnemonic == "autibsp"))
      next.linkKey = i.mnemonic.substr(4, 1);
    const bool memory = i.operands.find('[') != Str::npos && i.mnemonic != "lea" && i.mnemonic != "nop";
    if (const auto accesses = besteffort::memoryAccesses(i, arm, m.file.big))
      next.accesses = *accesses;
    else if (memory) {
      static const std::set<Str> reading = {"cmp", "test", "bt", "mul", "div", "idiv", "imul"};
      const bool first = i.operands.find('[') < i.operands.find(", ");
      next.memory = (arm ? i.mnemonic.starts_with("ld") : reading.contains(i.mnemonic) || (!first && i.mnemonic != "xchg"))
                        ? Op::Memory::reads : Op::Memory::writes;
    } else if (i.needsRelocation && (i.mnemonic.starts_with("st") || i.mnemonic == "push"))
      next.memory = Op::Memory::writes;
    next.unknownWrites = registers.writes;
    auto written = registers.writes;
    std::stable_partition(written.begin(), written.end(), [](const Str &r) { return r != "flags"; });
    // The base register update is exact. Only the memory access is unknown.
    const auto update = besteffort::baseUpdate(i, arm);
    if (update) {
      std::erase(written, update->dest);
      std::erase(next.unknownWrites, update->dest);
      if (std::find(next.args.begin(), next.args.end(), update->source) == next.args.end())
        next.args.push_back(update->source);
      const bool down = update->delta < 0;
      next.exact.push_back({update->dest, down ? "sub" : "add",
                            {update->source, "#" + std::to_string(std::abs(update->delta))}, 64});
      next.exactFirst = update->first;
    }
    const auto text = update && update->access ? *update->access
        : besteffort::intrinsicText(i, registers.reads, arm, update.has_value());
    const auto results = join(written);
    next.statement =
        (written.empty() ? ""
         : written.size() == 1 ? results + " = "
                                        : "(" + results + ") = ") +
        text.name + "(" + join(text.args) + "); /* " +
        source(i) + " */";
    // Register BSR followed immediately by XOR. No BSR flags can
    // reach another instruction. Its destination is undefined on zero.
    // Retain the unverified effect and explicitly stop on that path.
    if (!arm && !i.needsRelocation && i.mnemonic == "bsr" && parts.size() == 2 &&
        it != end && it == &i && it + 1 != end && it[1].va == i.va + i.size &&
        it[1].mnemonic == "xor" && !it[1].needsRelocation) {
      const auto bits = besteffort::registerBits(parts[0], false);
      const auto dest = besteffort::carrier(parts[0], false), src = besteffort::carrier(parts[1], false);
      if ((bits == 32 || bits == 64) && besteffort::registerBits(parts[1], false) == bits &&
          src.kind == besteffort::Carrier::value && dest.kind == besteffort::Carrier::value &&
          dest.name != "rsp" && src.name != "rsp") {
        const Str value = bits == 32 ? "(uint32_t)" + src.name : src.name;
        const Str count = bits == 32 ? "__builtin_clz" : "__builtin_clzll";
        next.args = {src.name};
        next.statement = dest.name + " = " + value + " ? " + std::to_string(bits - 1) + "u - " +
                         count + "(" + value + ") : (__builtin_trap(), 0u); /* " + source(i) +
                         "; zero leaves the destination undefined */";
      }
    }
    unknownFlags(next.unknownWrites);
    op = next;
    rename(op);
  };
  auto addSteps = [&](const Ins &i, Vec<Op> steps, unsigned first, Op &operation, Vec<Op> &after) {
    for (unsigned k = 0; k < steps.size(); k++) {
      auto &step = steps[k];
      step.address = i.va + first + k;
      if (first + k) {
        q.steps[step.address] = i.va;
        at[step.address] = &i;
      }
      step.definesFlags = step.flagsClobbered;
      if (k)
        after.push_back(std::move(step));
      else
        operation = std::move(step);
    }
  };
  // cmp, test and arithmetic with one ordinary memory operand: a load, the
  // register form, and for a memory destination a store. Never for LOCK.
  auto loadStep = [](const Ins &i, besteffort::Access &access) {
    Op load{i.va};
    load.code = "memory.access";
    load.reason.clear();
    load.observed = true;
    load.valueBits = 64;
    access.value = "mem";
    access.merges = false;
    load.args = access.reads();
    load.accesses = {access};
    return load;
  };
  // Flags of the x86 shifts, INC and DEC that decode() handles without them.
  auto addFlags = [&](const Ins &i, Op &op) {
    if (arm || op.code == "opaque" || op.flagOutput != Flags::unchanged || op.flagValues || !op.flagsClobbered)
      return;
    if ((i.mnemonic == "inc" || i.mnemonic == "dec") && op.args.size() == 2)
      op.flagOutput = i.mnemonic == "inc" ? Flags::increment : Flags::decrement;
    else if ((op.code == "shl" || op.code == "shr" || op.code == "ashr") && op.args.size() == 2 && immediate(op.args[1])) {
      Operands from{false, {}};
      const auto value = exact::resize(from.variable(op.args[0]), op.valueBits);
      const U count = std::stoull(op.args[1].substr(1));
      const auto node = op.code == "shl" ? Exact::shl : op.code == "shr" ? Exact::shr : Exact::sar;
      op.flagValues = std::make_shared<FlagValues>(
          shiftFlags(op.code, value, exact::shift(node, value, unsigned(count)), count, from.args));
    }
  };
  auto splitMemory = [&](const Ins &i, Op &operation, Vec<Op> &before, Vec<Op> &after) {
    static const std::set<Str> known = {"cmp", "test", "add", "sub", "and", "or", "xor", "imul", "mul", "div", "idiv",
                                        "adc", "sbb", "inc", "dec", "neg", "not", "shl", "sal", "shr", "sar", "rol", "ror",
                                        "shld", "shrd"};
    const bool sets = i.mnemonic.starts_with("set");
    if (arm || i.needsRelocation || !(known.contains(i.mnemonic) || sets || i.mnemonic.starts_with("cmov")))
      return false;
    auto parts = besteffort::splitOperands(i.operands);
    const auto place = std::find_if(parts.begin(), parts.end(), [](const Str &t) { return t.find('[') != Str::npos; });
    const bool wide = i.mnemonic.ends_with("mul") || i.mnemonic.ends_with("div");
    if (place == parts.end())
      return false;
    static const std::map<Str, Str> endings = {{"byte ", "b"}, {"word ", "w"}, {"dword", "d"}, {"qword", ""}};
    const auto ending = endings.find(place->substr(0, 5));
    Str scratch;
    for (const Str r : {"r8", "r9", "r10", "r11"})
      if (i.operands.find(r) == Str::npos)
        scratch = r;
    if (ending == endings.end() || scratch.empty())
      return false;
    const bool compares = i.mnemonic == "cmp" || i.mnemonic == "test";
    const bool store = place == parts.begin() && !compares && !wide;
    if (store && i.size < 3)
      return false; // no room for a third address
    Ins move = i;
    move.mnemonic = "mov";
    move.operands = scratch + ending->second + ", " + *place;
    move.stack.reset();
    auto loads = besteffort::memoryAccesses(move, false, m.file.big);
    if (!loads || loads->size() != 1 || !loads->front().typed)
      return false;
    if (wide) {
      *place = "mem";
      auto steps = wideSteps(i, false, parts, ending->second.empty() ? 64 : ending->second == "d" ? 32 : 0);
      if (steps.empty() || i.size <= steps.size())
        return false;
      addSteps(i, std::move(steps), 1, operation, after);
      before.push_back(loadStep(i, loads->front()));
      return true;
    }
    Ins rest = i;
    *place = scratch + ending->second;
    rest.operands = join(parts);
    rest.stack.reset();
    rest.lea.reset();
    rest.reads.clear();
    rest.writes = {"rflags"};
    for (size_t k = 0; k < parts.size(); k++)
      if (besteffort::carrier(parts[k], false).kind == besteffort::Carrier::value) {
        if (k || parts.size() == 2)
          rest.reads.push_back(parts[k]);
        if (!k && !compares)
          rest.writes.push_back(parts[k]);
      }
    rest.va = i.va + 1;
    Op decoded = decode(rest, false, true, true);
    if (decoded.dest == "rsp")
      return false;
    std::optional<Op> first; // reads the carry before the flags change
    if (decoded.code == "opaque") {
      auto steps = integerSteps(rest, false, scratch);
      if (steps.empty() || i.size < steps.size() + 1 + store)
        return false;
      decoded = std::move(steps.back());
      if (steps.size() > 1)
        first = std::move(steps.front());
    }
    addFlags(rest, decoded);
    split.push_back(rest);
    at[rest.va] = &split.back();
    q.steps[rest.va] = i.va;
    borrowed[rest.va] = scratch;
    operation = decoded;
    rename(operation);
    auto &access = loads->front();
    Op load = loadStep(i, access);
    if (sets) {
      // Only written. An unresolved condition still names the old value.
      load = Op{i.va};
      load.code = "copy";
      load.reason.clear();
      load.dest = "mem";
      load.args = {"#0"};
      load.valueBits = 64;
    }
    before.push_back(load);
    if (first) {
      // The carry is read at the address after the load, then the operation.
      first->address = rest.va;
      before.push_back(*first);
      operation.address = i.va + 2;
      operation.definesFlags = true;
      q.steps[operation.address] = i.va;
      at[operation.address] = &split.back();
      borrowed[operation.address] = scratch;
    }
    if (store) {
      load = loadStep(i, access);
      load.address = i.va + 2 + first.has_value();
      q.steps[load.address] = i.va;
      access.store = true;
      load.args = access.reads();
      load.accesses = {access};
      after.push_back(load);
    }
    return true;
  };
  for (int b = 0; b < n; b++) {
    auto &block = q.blocks[b];
    const U stop = b + 1 < n ? q.blocks[b + 1].va : UINT64_MAX;
    block.ops.clear();
    for (; it != end && it->va < stop; ++it) {
      const auto &i = *it;
      at[i.va] = &i;
      auto op = decode(i, arm, true, true);
      Vec<Op> before, after;
      const auto comment = " /* " + source(i) + " */";
      auto leave = [&](Str kind, Str statement) {
        op = Op{i.va};
        op.code = "leave." + kind;
        op.reason.clear();
        op.observed = true;
        op.statement = std::move(statement);
      };
      if (i.flow == "unknown") {
        leave("undecoded", "__undecoded();" + comment);
      } else if (i.flow == "trap") {
        leave("trap", "__trap();" + comment);
      } else if (i.flow == "return") {
        if (arm && (i.mnemonic == "retaa" || i.mnemonic == "retab" || pauthlr::returns(i.mnemonic))) {
          op = Op{i.va};
          op.code = "return";
          op.args = {"x0"};
          // The second modifier is read here too.
          if (const auto c = besteffort::carrier(i.operands, true); c.kind == besteffort::Carrier::value)
            op.args.push_back(c.name);
          else if (i.afterPACM && pauthlr::modifierAfterPACM(i.mnemonic))
            op.args.push_back("x16");
          op.valueBits = 64;
          op.reason = source(i);
        } else if (op.code != "return")
          leave("return", "return /* value unresolved */;" + comment);
      } else if (i.flow == "jump" && block.taken < 0 && q.callSites.contains(i.va) && q.callSites.at(i.va).epilogue) {
        leave("jump", "__jump(); /* " + source(i) + "; " + callerText(q.callSites.at(i.va)) + " */");
      } else if (i.flow == "jump" && block.taken < 0 &&
                 (q.tailTargets.contains(i.va) || (b == 0 && tailWrapper(m, firstInstruction, it, arm, abi)))) {
        q.tailTargets[i.va] = i.target;
        op = Op{i.va};
        op.code = "unknown.call";
        op.observed = true;
        op.unknownWrites = {"flags", "cmp_l", "cmp_r"};
        if (auto stub = m.importStubs.find(i.target); stub != m.importStubs.end()) {
          op.import = stub->second;
          op.noReturn = imports::neverReturns(m, op.import);
        }
        op.reason = source(i) + "; inferred tail call";
        if (!op.noReturn) op.reason += ", integer return assumed";
        op.statement = "__call";
      } else if (i.flow == "jump") {
        if (!i.direct || block.taken < 0) {
          Str targets;
          for (int to : q.succ[b])
            if (to < n)
              targets += (targets.empty() ? "" : ", ") + ("block_" + std::to_string(to));
          leave("jump", "__jump(); /* " + source(i) + "; " +
                (!targets.empty() ? "recovered table targets: " + targets
                 : i.indirectOperand ? "indirect target unresolved, any block may be next"
                                     : "leaves this function, target not modeled") + " */");
        } else
          op.code = "jump";
      } else if (i.flow == "conditional") {
        if (!arm && i.direct && (i.mnemonic == "jo" || i.mnemonic == "jno")) {
          op.code = "branch";
          op.reason.clear();
          op.args = {"cmp_l", "cmp_r"};
          op.relation = i.mnemonic == "jo" ? "overflow" : "no-overflow";
        }
        if (const Str relation = i.direct ? exactRelation(arm ? i.mnemonic : i.mnemonic.substr(1), arm) : "";
            op.code != "branch" && !relation.empty()) {
          op.code = "branch";
          op.reason.clear();
          op.args = {"cmp_l", "cmp_r"};
          op.relation = relation;
        }
        if (op.code != "branch") {
          op = Op{i.va};
          op.code = "branch";
          op.valueBits = 64;
          for (const auto &r : i.reads)
            if (auto c = besteffort::carrier(r, arm); c.kind == besteffort::Carrier::value)
              op.args.push_back(c.name);
          // LOOP also decrements its counter.
          for (const auto &r : i.writes)
            if (auto c = besteffort::carrier(r, arm); c.kind == besteffort::Carrier::value)
              op.unknownWrites.push_back(c.name);
          const bool registerTest = i.mnemonic.starts_with("cb") ||
              i.mnemonic.starts_with("tb") || i.mnemonic.find("cxz") != Str::npos || i.mnemonic == "loop";
          if (!registerTest && std::find(op.args.begin(), op.args.end(), "flags") == op.args.end())
            op.args.push_back("flags");
          op.predicateText = "__cond_" + safe(i.mnemonic) + "(" + join(op.args) +
                             (registerTest ? " /* " + source(i) + " */" : "") + ")";
        }
        if (block.taken < 0 || block.fall < 0)
          op.code = "branch.open";
        op.observed = true;
      } else if (i.flow == "call") {
        op = Op{i.va};
        op.code = "unknown.call";
        op.unknownWrites = {"flags", "cmp_l", "cmp_r"};
        op.reason.clear();
        op.observed = true;
        // describeCalls adds the arguments, results and this comment.
        op.reason = source(i);
        op.import = imports::callee(m, i);
        op.noReturn = !op.import.empty() && imports::neverReturns(m, op.import);
        op.stackProbe = abi.known() && imports::stackProbe(m, op.import);
        op.statement = "__call";
        if (arm ? i.mnemonic != "bl" : !besteffort::integerText(i.operands)) {
          Str target;
          for (const auto &part : besteffort::intrinsicText(i, {}, arm).args) {
            target += (target.empty() ? "" : ", ") + part;
            const auto r = part.substr(0, part.find(' '));
            if (besteffort::carrier(r, arm).kind == besteffort::Carrier::value)
              op.targetReads.push_back(r);
          }
          op.statement += "_indirect(" + target + ")";
        }
      } else if (op.code == "frame.establish") {
        op.code = "copy";
        op.dest = "rbp";
        op.args = {"rsp"};
        op.valueBits = 64;
      } else if (op.code == "stack.adjust") {
        const int by = op.displacement;
        op.code = by < 0 ? "sub" : "add";
        op.dest = "sp";
        op.args = {"sp", "#" + std::to_string(std::abs(by))};
        op.valueBits = 64;
        op.displacement = 0;
      } else if (auto steps = wideSteps(i, arm, besteffort::splitOperands(i.operands), 0); !steps.empty()) {
        op = Op{i.va};
        addSteps(i, std::move(steps), 0, op, after);
      } else if (auto same = i; !arm && (i.mnemonic == "seto" || i.mnemonic == "setno" ||
                                         i.mnemonic == "cmovo" || i.mnemonic == "cmovno") &&
                 (same.mnemonic = i.mnemonic.starts_with("set") ? "setb" : "cmovb",
                  op = decode(same, false, true, true), op.code != "opaque")) {
        op.relation = i.mnemonic == "seto" || i.mnemonic == "cmovo" ? "overflow" : "no-overflow";
      } else if (op.code == "opaque" || op.code.starts_with("frame.") ||
                 stackLoad(op.code) || stackStore(op.code) || op.stackOperand >= 0) {
        // An address in the image is a constant.
        const auto operands = besteffort::splitOperands(i.operands);
        const auto relative = operands.size() == 2 && !i.needsRelocation ? besteffort::memoryAddress(i, arm) : std::nullopt;
        if (const auto c = relative ? besteffort::carrier(operands[0], arm) : besteffort::Carrier{};
            relative && c.kind == besteffort::Carrier::value && besteffort::registerBits(operands[0], arm) == 64) {
          op = Op{i.va};
          op.code = "copy";
          op.reason.clear();
          op.dest = c.name;
          op.args = {"#" + std::to_string(*relative)};
          op.valueBits = 64;
        } else if (auto steps = integerSteps(i, arm); !steps.empty()) {
          op = Op{i.va};
          addSteps(i, std::move(steps), 0, op, after);
        } else if (auto xmm = arm ? Vec<Op>{} : besteffort::xmm::steps(i, m.file.big); !xmm.empty()) {
          addSteps(i, std::move(xmm), 0, op, after);
        } else if (!splitMemory(i, op, before, after))
          intrinsic(op);
      }
      addFlags(i, op);
      op.definesFlags |= op.unknownWrites.empty() && op.statement.empty() &&
                        op.predicateText.empty() &&
                        (op.code == "compare" || op.flagsClobbered ||
                         op.flagOutput != Flags::unchanged);
      const bool ends = op.noReturn;
      std::move(before.begin(), before.end(), std::back_inserter(block.ops));
      block.ops.push_back(std::move(op));
      std::move(after.begin(), after.end(), std::back_inserter(block.ops));
      if (ends) {
        // The path stops here. Later bytes of the block are not executed.
        auto &rest = q.afterNoReturn[i.va];
        for (++it; it != end && it->va < stop; ++it)
          rest.push_back(it);
        for (int to : q.succ[b])
          std::erase(q.pred[to], b);
        q.succ[b].clear();
        break;
      }
    }
  }
  checkDispatch(q, m, {firstInstruction, end}, image);
  // Blocks that can leave get an exit edge. After an unresolved indirect jump
  // any block may run next with the state at the jump.
  auto edge = [&](int from, int to) {
    if (std::find(q.succ[from].begin(), q.succ[from].end(), to) == q.succ[from].end()) {
      q.succ[from].push_back(to);
      q.pred[to].push_back(from);
    }
  };
  for (int b = 0; b < n; b++) {
    auto &block = q.blocks[b];
    const auto &op = block.ops.back();
    const auto &i = *block.terminal;
    // A recovered switch contributes candidate CFG edges. It does not
    // prove that every path to the dispatch used the guard or that every
    // table slot was readable. Keep the other possible successors here.
    if (op.code == "leave.jump" && i.indirectOperand && !q.checkedDispatch.contains(i.va))
      for (int to = 0; to < n; to++)
        edge(b, to);
    if (op.code == "leave.jump" ? i.indirectOperand || q.succ[b].empty()
                                : q.tailTargets.contains(op.address) || op.code.starts_with("leave.") || op.noReturn || op.code == "branch.open")
      edge(b, n);
    else if (q.succ[b].empty()) {
      block.trailer = "/* control continues past the decoded function end */";
      edge(b, n);
    }
    if (op.code == "branch.open" && block.fall < 0)
      block.trailer = "/* fallthrough continues past the decoded function end */";
  }
  q.dom = dominators(q.succ, q.pred, 0);
  q.post = dominators(q.pred, q.succ, n);
  // Replacing a consumer can remove a flag producer, so repeat until stable.
  auto unresolved = [&](Op &op) {
    op.exactPredicate = false;
    op.flagsNeeded = 0;
    if (op.code == "branch" || op.code == "branch.open") {
      op.args = {"flags"};
      op.predicateText = "__cond_" + safe(at.at(op.address)->mnemonic) + "(flags)";
    } else
      intrinsic(op);
  };
  // Where the paths do not agree on one comparison, a condition can still
  // test bits of `flags`, if every operation that reaches it sets those bits
  // exactly.
  auto knownFlags = [&] {
    std::map<U, unsigned> before;
    Vec<unsigned> out(n, flagAll);
    for (bool changed = true; changed;) {
      changed = false;
      for (int b = 0; b < n; b++) {
        if (!q.dom.visited[b])
          continue;
        unsigned known = b ? flagAll : 0;
        for (int from : q.pred[b])
          if (q.dom.visited[from])
            known &= out[from];
        for (const auto &op : q.blocks[b].ops) {
          before[op.address] = known;
          const bool unknown = std::find(op.unknownWrites.begin(), op.unknownWrites.end(), "flags") != op.unknownWrites.end();
          if (unknown || op.code == "opaque")
            known = 0;
          else if (op.definesFlags) {
            const auto values = flagValues(op, arm);
            known = !values ? 0 : values->unchangedIf ? known & (values->defined() | values->keeps)
                                                      : values->defined() | (known & values->keeps);
          }
        }
        changed |= known != out[b];
        out[b] = known;
      }
    }
    return before;
  };
  for (bool changed = true; changed;) {
    changed = false;
    const auto known = knownFlags();
    for (int b = 0; b < n; b++)
      if (q.dom.visited[b])
        for (auto &op : q.blocks[b].ops)
          if (op.flagsNeeded & ~known.at(op.address)) {
            unresolved(op);
            changed = true;
          }
    if (changed)
      continue;
    q.resolveFlags([&](Op &op) {
      changed = true;
      const unsigned needed = flagsRead(op.relation, arm);
      if (!needed || (needed & ~known.at(op.address)))
        return unresolved(op);
      op.flagsNeeded = needed;
      op.exactPredicate = true;
      op.predicateText = flagPredicate(op.relation, arm);
      auto swap = [](Vec<Str> &args) {
        std::erase(args, "cmp_l");
        std::erase(args, "cmp_r");
        args.push_back("flags");
      };
      swap(op.args);
      for (auto &effect : op.exact)
        swap(effect.args);
      if (op.conditional && op.flagValues)
        swap(op.flagValues->args);
    });
  }
  // Print `flags` as a value when something reads its bits.
  bool exactly = q.callerState.producers.contains("flags");
  unsigned wanted = exactly ? flagAll : 0;
  for (int b = 0; b < n; b++)
    if (q.dom.visited[b])
      for (const auto &op : q.blocks[b].ops) {
        wanted |= op.flagsNeeded;
        exactly |= op.flagsNeeded != 0;
        if (!op.flagsNeeded && std::find(op.args.begin(), op.args.end(), "flags") != op.args.end())
          wanted = flagAll;
      }
  if (exactly)
    for (auto &block : q.blocks)
      for (auto &op : block.ops)
        if (op.definesFlags && !op.packedFlags)
          if (const auto values = flagValues(op, arm))
            op.packedFlags = packFlags(*values, wanted, arm);
  // Only registers mentioned elsewhere in the function can be observed.
  Names mentioned;
  for (auto &block : q.blocks)
    for (auto &op : block.ops) {
      for (const auto &a : op.args)
        if (!immediate(a)) mentioned.insert(a);
      for (const auto &w : writes(op)) mentioned.insert(w);
    }
  for (const Str r : {"mem", "xmm_mem", "high", "remainder", "carry"})
    mentioned.erase(r); // set and used inside one instruction
  // An argument register can hold an entry value that the function never names.
  if (abi.known() && std::any_of(q.blocks.begin(), q.blocks.end(), [](const Block &block) {
        return std::any_of(block.ops.begin(), block.ops.end(),
                           [](const Op &op) { return op.code == "unknown.call"; });
      }))
    mentioned.insert(abi.integers.begin(), abi.integers.end());
  // Code outside the decoded function can read any register.
  for (auto &block : q.blocks)
    if (!block.trailer.empty() || block.ops.back().code == "branch.open")
      for (const auto &r : mentioned)
        if (r != "cmp_l" && r != "cmp_r")
          block.exits.insert(r);
  auto internal = [](const Str &r) { return r == "cmp_l" || r == "cmp_r" || r == "flags"; };
  for (auto &block : q.blocks)
    for (auto &op : block.ops) {
      if (op.code == "return") {
        // The caller still sees these. The stack pointer, the return address
        // and saved registers must never look unused.
        const Str front = op.args.front(), link = "x30";
        for (const auto &r : mentioned) {
          const bool visible = !abi.known() || abi.kept.contains(r) || abi.keptLow.contains(r) || (arm && r == link) ||
                               std::find(abi.results.begin(), abi.results.end(), r) != abi.results.end();
          if (r != front && (q.callerState.producers.contains(r) || (!internal(r) && visible)))
            op.args.push_back(r);
        }
        continue;
      }
      const bool clobber = op.code == "unknown.clobber" || op.code == "unknown.call";
      if (!clobber && (op.code.compare(0, 6, "leave.") || op.code == "leave.trap"))
        continue;
      for (const auto &r : mentioned) {
        const bool scratch = internal(r) || r == "x16" || r == "x17" || r == "x30";
        const bool changed = q.callSites.contains(op.address) && q.callSites.at(op.address).producers.contains(r);
        if (op.code == "unknown.call" && !changed && (abi.kept.contains(r) || (op.stackProbe && !scratch)))
          op.keptWrites.push_back(r);
        else if (op.code == "unknown.call" && abi.keptLow.contains(r)) {
          op.lowWrites.push_back(r);
          op.valueBits = abi.lowBits;
        } else if (clobber && std::find(op.unknownWrites.begin(), op.unknownWrites.end(), r) ==
                           op.unknownWrites.end())
          op.unknownWrites.push_back(r);
        // Comparison operands are internal. A call does not take flags.
        if (r != "cmp_l" && r != "cmp_r" &&
            !(r == "flags" && op.code == "unknown.call"))
          op.args.push_back(r);
      }
    }
  for (int i = 0; i < n; i++)
    if (q.dom.visited[i])
      for (int j : q.succ[i])
        if (j < n && q.dom.paths[i][j])
          q.loops[j] |= naturalLoop(j, i, q.pred, q.dom);
}
// Offsets from the stack pointer at entry. A value has one only when every
// path and every step gives the same exact distance. Runs after dataflow.
void trackStack(Program &q, const Image &m, bool arm) {
  const Str pointer = arm ? "sp" : "rsp";
  auto constant = [&](const Str &arg) -> std::optional<U> {
    if (immediate(arg))
      return std::stoull(arg.substr(1));
    const auto &d = q.defs.at(q.index.at(arg));
    if (d.state == Definition::constant)
      return d.value;
    return {};
  };
  struct Value { Definition::StackState state; int64_t offset; };
  const Value none{Definition::notKnown, 0};
  auto of = [&](const Str &arg) -> Value {
    if (immediate(arg))
      return {Definition::notKnown, 0};
    const auto &d = q.defs.at(q.index.at(arg));
    return {d.stack, d.stackOffset};
  };
  auto move = [&](Value v, U by) -> Value {
    if (v.state != Definition::atOffset)
      return v;
    // Beyond any real frame an offset is more likely a wrapped number.
    const auto to = static_cast<int64_t>(U(v.offset) + by);
    constexpr int64_t limit = int64_t{1} << 31;
    return to > limit || to < -limit ? Value{Definition::notKnown, 0} : Value{Definition::atOffset, to};
  };
  auto evaluate = [&](const Definition &d) -> Value {
    if (d.conflict)
      return none;
    if (d.op == "input")
      return d.var == pointer ? Value{Definition::atOffset, 0} : none;
    if (d.op == "phi") {
      Value merged{Definition::undecided, 0};
      for (const auto &arg : d.args) {
        const auto v = of(arg);
        if (v.state == Definition::undecided)
          continue;
        if (v.state == Definition::notKnown ||
            (merged.state == Definition::atOffset && merged.offset != v.offset))
          return none;
        merged = v;
      }
      return merged;
    }
    if (d.operationBits != 64 || d.args.empty())
      return none;
    if ((d.op == "copy" || d.op == "call.keep") && d.args.size() == 1)
      return of(d.args[0]);
    if ((d.op == "add" || d.op == "sub") && d.args.size() == 2) {
      if (const auto by = constant(d.args[1]))
        return move(of(d.args[0]), d.op == "add" ? *by : U{0} - *by);
      if (const auto by = constant(d.args[0]); by && d.op == "add")
        return move(of(d.args[1]), *by);
    }
    if (d.op == "address.u64") {
      const auto index = constant(d.args[1]), scale = constant(d.args[2]), disp = constant(d.args[3]);
      if (index && scale && disp)
        return move(of(d.args[0]), *index * *scale + *disp);
    }
    return none;
  };
  auto settle = [&] {
  for (auto &d : q.defs)
    d.stack = Definition::undecided, d.stackOffset = 0;
  // Each value moves from undecided to one offset to unknown, at most once.
  for (bool changed = true; changed;) {
    changed = false;
    for (auto &d : q.defs) {
      if (d.stack == Definition::notKnown)
        continue;
      auto v = evaluate(d);
      if (d.stack == Definition::atOffset &&
          (v.state != Definition::atOffset || v.offset != d.stackOffset))
        v = none;
      if (v.state != d.stack) {
        d.stack = v.state;
        d.stackOffset = v.offset;
        changed = true;
      }
    }
  }
  };
  // The first step after an entry value, a call or a merge that led here.
  auto origin = [&](Str id) -> Definition & {
    for (;;) {
      auto &d = q.defs.at(q.index.at(id));
      if (d.op != "copy" && d.op != "add" && d.op != "sub" && d.op != "address.u64")
        return d;
      auto from = std::find_if(d.args.begin(), d.args.end(), [&](const Str &arg) {
        return !immediate(arg) && q.defs.at(q.index.at(arg)).stack == Definition::atOffset; });
      if (from == d.args.end())
        return d;
      id = *from;
    }
  };
  auto offset = [](int64_t n) { return std::to_string(n); };
  // The compiler's unwind information holds at every call, and a function
  // must return with the stack pointer it was given. Where the tracked value
  // disagrees, one of its steps did not happen as printed.
  for (bool again = true; again;) {
    again = false;
    q.stackAgreed = q.stackNoEvidence = q.stackNoOffset = 0;
    settle();
    for (size_t b = 0; b < q.blocks.size() && !again; b++) {
      if (!q.dom.visited[b])
        continue;
      for (const auto &op : q.blocks[b].ops) {
        std::optional<unwind::Expected> want;
        if (q.tailTargets.contains(op.address))
          want = unwind::Expected{pointer, 0, "the calling convention"};
        else if (op.code == "unknown.call")
          want = unwind::atCall(m, op.address);
        else if (op.code == "return" || op.code == "leave.return")
          want = unwind::Expected{pointer, 0, "the calling convention"};
        if (!want) {
          q.stackNoEvidence += op.code == "unknown.call";
          continue;
        }
        const auto at = std::find(op.args.begin(), op.args.end(), want->reg);
        if (at == op.args.end())
          continue;
        const auto &id = q.uses.at(op.address)[at - op.args.begin()];
        const auto &d = q.defs.at(q.index.at(id));
        if (d.stack != Definition::atOffset || d.stackOffset == want->offset) {
          ++(d.stack == Definition::atOffset ? q.stackAgreed : q.stackNoOffset);
          continue;
        }
        q.conflicts.push_back({op.address, want->reg, d.stackOffset, want->offset, want->source});
        auto &root = origin(id);
        root.conflict = true;
        root.stackReason = "conflicts with " + want->source + " at " + Str([addr(op.address) UTF8String]) +
            ", which puts " + want->reg + " at " + offset(want->offset) + " and not " + offset(d.stackOffset);
        again = true;
        break;
      }
    }
  }
  for (bool changed = !q.conflicts.empty(); changed;) {
    changed = false;
    for (auto &d : q.defs)
      if (d.stackReason.empty() && d.stack == Definition::notKnown)
        for (const auto &arg : d.args)
          if (!immediate(arg))
            if (const auto &reason = q.defs.at(q.index.at(arg)).stackReason; !reason.empty()) {
              d.stackReason = reason;
              changed = true;
              break;
            }
  }
}
// What stack memory is known to hold. Only the frame below the entry stack
// pointer is tracked. Globals and memory of the caller are always read anew.
//
// - A stored value is reused only at the same offset and width, when nothing in
//   between could have changed one of its bytes.
// - A store through an unknown pointer changes every slot once the address of
//   any slot has escaped, because the size of the escaped object is not known.
//   If that pointer could come from the stack it changes all slots.
// - An address escapes when it is stored, is in a register at a call, is used by
//   an operation outside the model, or merges with a value that is not known.
// - A slot that holds the entry value of a saved register is not part of an
//   object of the program, so an escaped address of another slot cannot reach it.
//   Like all that survives a call, this is inferred.
void trackMemory(Program &q, bool arm, const besteffort::Convention &abi) {
  const int n = q.blocks.size();
  const Str pointer = arm ? "sp" : "rsp", frame = arm ? "x29" : "rbp";
  auto def = [&](const Str &id) -> const Definition & { return q.defs[q.index.at(id)]; };
  std::map<U, const Op *> at;
  for (int b = 0; b < n; b++)
    if (q.dom.visited[b])
      for (const auto &op : q.blocks[b].ops)
        at[op.address] = &op;
  auto used = [&](const Op &op, const Str &r) -> const Str & {
    return q.uses.at(op.address)[std::find(op.args.begin(), op.args.end(), r) - op.args.begin()];
  };
  auto compares = [](const Str &r) { return r == "cmp_l" || r == "cmp_r" || r == "flags"; };
  // Values that could be, or be computed from, an address in this frame.
  Vec<char> derived(q.defs.size(), 0);
  bool leaked = false;
  auto isDerived = [&](const Str &id) { return !immediate(id) && derived[q.index.at(id)]; };
  auto offsetOf = [&](const Str &id) -> std::optional<int64_t> {
    if (immediate(id) || def(id).stack != Definition::atOffset)
      return {};
    return def(id).stackOffset;
  };
  auto escaping = [&](const Op &op) {
    Vec<Str> out;
    auto add = [&](const Str &id) { if (isDerived(id)) out.push_back(id); };
    if (op.authenticates || op.code.starts_with("leave."))
      return out;
    if (!op.accesses.empty()) {
      for (const auto &access : op.accesses)
        if (access.store && !immediate(access.value))
          if (std::find(op.args.begin(), op.args.end(), access.value) != op.args.end())
            add(used(op, access.value));
    } else if (op.code == "unknown.call" || op.code == "unknown.clobber" || op.code == "unknown.intrinsic")
      for (const auto &r : op.args)
        if (!(op.code == "unknown.call" && abi.known() && (r == pointer || r == frame)) && !compares(r))
          add(used(op, r));
    return out;
  };
  for (bool again = true; again;) {
    again = false;
    for (bool changed = true; changed;) {
      changed = false;
      for (size_t k = 0; k < q.defs.size(); k++) {
        const auto &d = q.defs[k];
        if (derived[k] || compares(d.var))
          continue;
        bool from = false;
        auto any = [&](size_t count) {
          for (size_t j = 0; j < std::min(count, d.args.size()); j++)
            from |= isDerived(d.args[j]);
        };
        if (d.op == "input")
          from = d.var == pointer;
        else if (d.op == "memory.load")
          from = leaked;
        else if (d.op == "unknown.write") {
          const auto &op = *at.at(d.va);
          if (op.code == "unknown.call" || !op.accesses.empty())
            from = leaked;
          else
            for (const auto &r : op.args)
              from |= !compares(r) && !(op.authenticates && r == pointer) && isDerived(used(op, r));
        } else
          any(d.op == "select" ? 2 : d.op == "setcc8" ? 1 : d.args.size());
        if (from)
          derived[k] = changed = true;
      }
    }
    if (!leaked) {
      for (const auto &[va, op] : at)
        leaked |= !escaping(*op).empty();
      for (size_t k = 0; k < q.defs.size(); k++)
        leaked |= q.defs[k].op == "phi" && derived[k] && q.defs[k].stack != Definition::atOffset;
      again = leaked;
    }
  }
  struct Slot {
    Str value;
    unsigned index, width; // byte of the value, bytes in the store
    U at;
    bool inferred;
  };
  struct State {
    bool reached = false, escaped = false;
    std::map<int64_t, Slot> bytes;
  };
  struct Place { bool stack = false; std::optional<int64_t> offset; };
  auto place = [&](const Op &op, const besteffort::Access &access) {
    Place out;
    for (const auto &r : access.addressReads())
      out.stack |= isDerived(used(op, r));
    if (out.stack && access.at.index.empty())
      if (const auto base = offsetOf(used(op, access.at.base)))
        out.offset = *base + access.at.offset;
    return out;
  };
  // Eight-byte units that the function stores to, and addresses that escape.
  std::set<int64_t> written, exposed;
  bool writtenUnknown = false;
  // Bytes that the function loads, and addresses that it stores or passes on.
  // Such a slot belongs to a local object and is a weak sign of an argument.
  std::set<int64_t> loadedBytes, taken;
  bool loadedUnknown = false, takenUnknown = false;
  // Computed in this function from the stack pointer, not through memory.
  Vec<char> computed(q.defs.size(), 0);
  for (bool changed = true; changed;) {
    changed = false;
    for (size_t k = 0; k < q.defs.size(); k++) {
      const auto &d = q.defs[k];
      if (computed[k] || !derived[k] || d.op == "memory.load" || d.op.starts_with("unknown."))
        continue;
      if (d.op == "input" || std::any_of(d.args.begin(), d.args.end(), [&](const Str &arg) {
            return !immediate(arg) && computed[q.index.at(arg)]; }))
        computed[k] = changed = true;
    }
  }
  auto isComputed = [&](const Str &id) { return !immediate(id) && computed[q.index.at(id)]; };
  auto unit = [](int64_t offset) { return offset >= 0 ? offset / 8 : -((7 - offset) / 8); };
  for (const auto &[va, op] : at) {
    for (const auto &access : op->accesses)
      if (const auto to = place(*op, access); access.store && to.offset)
        for (int64_t k = unit(*to.offset); k <= unit(*to.offset + access.bytes - 1); k++)
          written.insert(k);
      else
        writtenUnknown |= access.store && to.stack;
    for (const auto &access : op->accesses) {
      if (access.store) {
        const auto to = place(*op, access);
        if (!arm && to.stack && (!to.offset || (*to.offset < 8 && *to.offset > -int64_t(access.bytes))))
          q.returnSlotWrites.insert(op->address);
        continue;
      }
      const auto from = place(*op, access);
      for (const auto &r : access.addressReads())
        loadedUnknown |= !from.offset && isComputed(used(*op, r));
      for (unsigned k = 0; from.offset && k < access.bytes; k++)
        loadedBytes.insert(*from.offset + k);
    }
    if (op->memory != Op::Memory::none || op->code == "unknown.clobber")
      for (const auto &r : op->args)
        loadedUnknown |= !compares(r) && isComputed(used(*op, r));
    for (const auto &r : op->args) {
      const bool passed = op->code == "unknown.call"
          ? std::find(abi.integers.begin(), abi.integers.end(), r) != abi.integers.end()
          : std::any_of(op->accesses.begin(), op->accesses.end(), [&](const auto &a) { return a.store && a.value == r; });
      if (const auto &id = used(*op, r); passed && isComputed(id)) {
        if (const auto offset = offsetOf(id))
          taken.insert(*offset);
        else
          takenUnknown = true;
      }
    }
    writtenUnknown |= op->code == "unknown.clobber" || op->memory == Op::Memory::writes;
    for (const auto &id : escaping(*op))
      if (const auto offset = offsetOf(id))
        exposed.insert(*offset);
  }
  // PACIxSP of the entry return address, still a saved register.
  auto signer = [&](const Str &id) -> const Op * {
    if (immediate(id) || def(id).op != "unknown.write" || def(id).var != "x30")
      return nullptr;
    const auto &op = *at.at(def(id).va);
    return op.signsLink &&
                   std::find(op.args.begin(), op.args.end(), "x30") != op.args.end() && used(op, "x30") == "in_x30"
               ? &op : nullptr;
  };
  auto saved = [&](const State &s, int64_t offset) {
    const auto it = s.bytes.find(offset);
    if (!abi.known() || it == s.bytes.end() || it->second.width != 8)
      return false;
    const auto &value = it->second.value;
    const Str r = value.starts_with("in_") ? value.substr(3) : "";
    if (!(r != pointer && (abi.kept.contains(r) || (arm && r == "x30"))) && !signer(value))
      return false;
    const int64_t start = offset - it->second.index;
    const auto near = exposed.lower_bound(start);
    if (near != exposed.end() && *near < start + 8)
      return false;
    for (int k = 0; k < 8; k++)
      if (const auto part = s.bytes.find(start + k); part == s.bytes.end() || part->second.value != value ||
                                                     part->second.index != unsigned(k) || part->second.width != 8)
        return false;
    return true;
  };
  auto keepSaved = [&](State &s) {
    std::map<int64_t, Slot> kept;
    for (const auto &[offset, slot] : s.bytes)
      if (saved(s, offset))
        kept.emplace(offset, slot);
    s.bytes = std::move(kept);
  };
  auto unknownStore = [&](State &s, bool stack) {
    if (stack)
      s.bytes.clear();
    else if (s.escaped)
      keepSaved(s);
    for (auto &[offset, slot] : s.bytes)
      slot.inferred = true;
  };
  auto step = [&](State &s, const Op &op, bool record) {
    s.escaped |= !escaping(op).empty();
    for (const auto &access : op.accesses) {
      if (access.store || !access.typed || access.value.empty())
        continue;
      const auto from = place(op, access);
      if (!record || !from.offset)
        continue;
      auto &loaded = q.loads[access.value + "_" + std::to_string(op.address)];
      loaded.slot = from.offset;
      loaded.bytes = access.bytes;
      const auto first = s.bytes.find(*from.offset);
      bool whole = first != s.bytes.end() && first->second.width == access.bytes;
      for (unsigned k = 0; k < access.bytes; k++) {
        const auto it = s.bytes.find(*from.offset + k);
        if (it == s.bytes.end()) {
          whole = false;
          continue;
        }
        whole = whole && it->second.index == k && it->second.value == first->second.value && it->second.width == access.bytes;
        loaded.inferred |= it->second.inferred;
        if (std::find(loaded.overlaps.begin(), loaded.overlaps.end(), it->second.value) == loaded.overlaps.end())
          loaded.overlaps.push_back(it->second.value);
      }
      if (whole) {
        loaded.value = first->second.value;
        loaded.storedAt = first->second.at;
      }
    }
    for (const auto &access : op.accesses) {
      if (!access.store)
        continue;
      const auto to = place(op, access);
      if (record && access.typed && to.offset)
        q.storeSlots[op.address] = *to.offset - access.at.offset;
      if (!to.offset) {
        unknownStore(s, to.stack);
        continue;
      }
      for (unsigned k = 0; k < access.bytes; k++)
        s.bytes.erase(*to.offset + k);
      if (!access.typed || access.highByte || *to.offset + access.bytes > 0)
        continue;
      const Str value = immediate(access.value) ? access.value : used(op, access.value);
      for (unsigned k = 0; k < access.bytes; k++)
        s.bytes[*to.offset + k] = {value, k, access.bytes, op.address, false};
    }
    if (op.memory == Op::Memory::writes) {
      bool stack = false;
      for (const auto &r : op.args)
        stack |= !compares(r) && isDerived(used(op, r));
      unknownStore(s, stack);
    }
    if (op.code == "unknown.clobber") {
      s.escaped = true;
      s.bytes.clear();
    }
    if (op.code == "unknown.call") {
      const auto at = std::find(op.args.begin(), op.args.end(), pointer);
      const auto low = at == op.args.end() ? std::nullopt : offsetOf(used(op, pointer));
      // A pointer that the function never names is still the one from entry,
      // so there is no frame that could hold arguments.
      if (record && at == op.args.end())
        q.outgoing[op.address].known = true;
      if (record && low && abi.known()) {
        auto &out = q.outgoing[op.address];
        out.known = true;
        int64_t slot = *low + abi.shadow;
        bool filler = false;
        // No function loads its own outgoing arguments, so a slot that is
        // loaded somewhere is a local variable and the arguments end there.
        auto local = [&] {
          const auto stored = s.bytes.find(slot);
          const auto it = loadedBytes.lower_bound(slot);
          return it != loadedBytes.end() && *it < slot + (stored == s.bytes.end() ? 8 : stored->second.width);
        };
        while (slot < 0 && !saved(s, slot) && !local()) {
          const auto it = s.bytes.find(slot);
          if (it == s.bytes.end() || it->second.index)
            break;
          const auto &stored = it->second;
          bool whole = true;
          for (unsigned k = 0; k < stored.width; k++) {
            const auto part = s.bytes.find(slot + k);
            whole = whole && part != s.bytes.end() && part->second.index == k && part->second.at == stored.at;
          }
          // A scalar SIMD spill may be a floating-point argument. Its
          // integer bit pattern alone cannot establish the call type.
          const bool simd = arm && stored.width < 16 && !immediate(stored.value) && def(stored.value).var.starts_with("v");
          if (simd && (slot != *low || stored.width != 8 || abi.name != "Apple ARM64"))
            break;
          // A register that carries no argument was stored to keep it or to
          // align the stack.
          const Str r = stored.value.starts_with("in_") ? stored.value.substr(3) : "";
          filler = !simd && !r.empty() && std::find(abi.integers.begin(), abi.integers.end(), r) == abi.integers.end();
          if (!whole || filler)
            break;
          const auto object = taken.upper_bound(slot);
          const bool address = takenUnknown || (object != taken.begin() && *std::prev(object) >= *low);
          out.slots.push_back({slot - *low, stored.width, stored.value, stored.at, loadedUnknown || address, simd});
          // Apple packs small arguments. Others use eight bytes for each.
          const int64_t next = slot + stored.width;
          // Apple may leave alignment padding between narrow arguments.
          // Require an intact store at the natural offset for its width.
          if (abi.name == "Apple ARM64" && !s.bytes.contains(next)) {
            const auto aligned = s.bytes.lower_bound(next);
            if (aligned != s.bytes.end() && !aligned->second.index) {
              const auto width = aligned->second.width;
              if ((width == 2 || width == 4) && aligned->first == next + (width - (next - *low) % width) % width) {
                slot = aligned->first;
                continue;
              }
            }
          }
          const auto packed = s.bytes.find(next);
          slot = packed != s.bytes.end() && !packed->second.index ? next : next + (8 - (next - *low) % 8) % 8;
        }
        out.more = !filler && slot < 0 && !local() && !saved(s, slot) && (writtenUnknown || written.contains(unit(slot)));
      }
      if (!low || !abi.known())
        s.bytes.clear();
      else {
        // Everything below the pointer and the callee's own area above it.
        s.bytes.erase(s.bytes.begin(), s.bytes.lower_bound(*low + abi.shadow));
        // Stack arguments lie next, without a gap. Their number is not known.
        for (int64_t k = unit(*low + abi.shadow + 7); k < 0 && (writtenUnknown || written.contains(k)); k++) {
          if (saved(s, 8 * k))
            break;
          s.bytes.erase(s.bytes.lower_bound(8 * k), s.bytes.lower_bound(8 * k + 8));
        }
        unknownStore(s, false);
      }
    }
    if (const Str id = pointer + "_" + std::to_string(op.address); q.index.contains(id) && op.code != "unknown.call") {
      if (const auto low = offsetOf(id))
        s.bytes.erase(s.bytes.begin(), s.bytes.lower_bound(*low - abi.redZone));
      else
        s.bytes.clear();
    }
  };
  Vec<State> in(n);
  auto merge = [&](State &to, const State &from) {
    if (!to.reached) {
      to = from;
      return true;
    }
    bool changed = from.escaped && !to.escaped;
    to.escaped |= from.escaped;
    for (auto it = to.bytes.begin(); it != to.bytes.end();) {
      const auto other = from.bytes.find(it->first);
      if (other == from.bytes.end() || other->second.value != it->second.value ||
          other->second.index != it->second.index || other->second.width != it->second.width) {
        it = to.bytes.erase(it);
        changed = true;
        continue;
      }
      changed |= (other->second.inferred && !it->second.inferred) || other->second.at < it->second.at;
      it->second.inferred |= other->second.inferred;
      it->second.at = std::min(it->second.at, other->second.at);
      ++it;
    }
    return changed;
  };
  Vec<char> mixes(n, 0); // an address merges with something unknown here
  for (int b = 0; b < n; b++)
    if (q.dom.visited[b])
      for (const auto &r : q.blocks[b].liveIn)
        if (const auto it = q.index.find(q.phi(b, r)); it != q.index.end() && derived[it->second] &&
                                                      q.defs[it->second].stack != Definition::atOffset)
          mixes[b] = 1;
  in[0].reached = true;
  Vec<int> queue{0};
  auto run = [&](int b, bool record) {
    State s = in[b];
    s.escaped |= mixes[b] != 0;
    for (const auto &op : q.blocks[b].ops)
      step(s, op, record);
    return s;
  };
  while (!queue.empty()) {
    const int b = queue.back();
    queue.pop_back();
    const State out = run(b, false);
    for (int to : q.succ[b])
      if (to < n && q.dom.visited[to] && merge(in[to], out))
        queue.push_back(to);
  }
  for (int b = 0; b < n; b++)
    if (q.dom.visited[b])
      run(b, true);
  // Different values correctly disappear at the memory meet. At a call
  // immediately after a join, separately check whether every incoming
  // block supplied the same full-width argument slot. Never forward a value.
  if (abi.name == "Apple ARM64") {
    for (int b = 1; b < n; ++b) {
      if (!q.dom.visited[b] || q.pred[b].size() < 2 || q.blocks[b].ops.empty()) continue;
      const auto &call = q.blocks[b].ops.front();
      if (call.code != "unknown.call" || call.stackProbe ||
          std::find(call.args.begin(), call.args.end(), pointer) == call.args.end()) continue;
      auto &out = q.outgoing[call.address];
      if (!out.known || !out.slots.empty()) continue;
      const auto low = offsetOf(used(call, pointer));
      if (!low || *low > -8 || *low % 16) continue;
      const auto load = loadedBytes.lower_bound(*low);
      if (load != loadedBytes.end() && *load < *low + 8) continue;
      auto producer = [&](int pred) -> std::optional<U> {
        if (pred >= n || !q.dom.visited[pred]) return {};
        const auto state = run(pred, false);
        const auto first = state.bytes.find(*low);
        if (first == state.bytes.end() || saved(state, *low)) return {};
        const auto &slot = first->second;
        if (slot.width != 8 || slot.at < q.blocks[pred].va || slot.at > q.blocks[pred].terminal->va ||
            (!immediate(slot.value) && !def(slot.value).var.starts_with("x"))) return {};
        for (unsigned k = 0; k < 8; ++k) {
          const auto part = state.bytes.find(*low + k);
          if (part == state.bytes.end() || part->second.at != slot.at || part->second.index != k) return {};
        }
        return slot.at;
      };
      for (int pred : q.pred[b]) {
        const auto store = producer(pred);
        if (!store) { out.firstStores.clear(); break; }
        out.firstStores.insert(*store);
      }
    }
  }
  // An authenticated return address that was signed here with the same key
  // and stack pointer, and was kept in a register or a slot in between.
  for (int b = 0; b < n; b++) {
    if (!q.dom.visited[b])
      continue;
    for (auto &op : q.blocks[b].ops) {
      if (op.linkKey.empty() || op.signsLink ||
          std::find(op.args.begin(), op.args.end(), "x30") == op.args.end())
        continue;
      Str id = used(op, "x30");
      if (const auto it = q.loads.find(id); it != q.loads.end() && !it->second.value.empty())
        id = it->second.value;
      const auto *sign = signer(id);
      if (!sign || sign->linkKey != op.linkKey)
        continue;
      const auto then = offsetOf(used(*sign, pointer)), now = offsetOf(used(op, pointer));
      if (!then || !now || *then != *now)
        continue;
      q.restored.insert("x30_" + std::to_string(op.address));
      if (const auto end = op.statement.rfind(" */"); end != Str::npos)
        op.statement.insert(end, "; restores the return address from entry, inferred");
    }
  }
}
// An incoming address by itself gives no length. Accept a SysV object
// copy only when the same basic block moves a contiguous local range
// onto the outgoing stack, with no intervening memory operations.
static bool outgoingCopy(const Program &q, const Op &call, const Program::Outgoing &out, int64_t requiredEnd) {
  if (!out.known || out.slots.size() < 2) return false;
  std::optional<int64_t> source;
  std::set<U> loads, stores;
  int64_t size = 0;
  for (const auto &slot : out.slots) {
    const auto loaded = q.loads.find(slot.value);
    if (slot.offset != size || (slot.bytes != 8 && slot.bytes != 16) || loaded == q.loads.end() ||
        !loaded->second.slot || loaded->second.bytes != slot.bytes) return false;
    if (!source) source = *loaded->second.slot;
    if (*loaded->second.slot != *source + size) return false;
    const U load = q.defs.at(q.index.at(slot.value)).va;
    if (load >= slot.storedAt) return false;
    loads.insert(load);
    stores.insert(slot.storedAt);
    size += slot.bytes;
  }
  const auto dest = q.storeSlots.find(out.slots.front().storedAt);
  if (size <= 16 || size < requiredEnd || dest == q.storeSlots.end() || !dest->second ||
      *source < *dest->second + size || *source + size > 0) return false;
  for (const auto &block : q.blocks) {
    if (block.va > *loads.begin() || block.terminal->va < call.address) continue;
    unsigned between = 0;
    for (const auto &op : block.ops) {
      if (op.address < *loads.begin()) continue;
      if (&op == &call) return true;
      if (loads.contains(op.address) || stores.contains(op.address)) continue;
      if (++between > 8 || !op.accesses.empty() || op.memory != Op::Memory::none ||
          op.code == "unknown.clobber" || op.code == "unknown.call") return false;
    }
    return false;
  }
  return false;
}
// Trust, argument evidence and call text. Runs after dataflow.
void describeCalls(Program &q, const Vec<Ins> &code, bool arm, const besteffort::Convention &abi) {
  const int n = q.blocks.size();
  std::map<U, besteffort::CalleeEntry> callees; // by address of the call
  auto eachOp = [&](auto visit) {
    for (int b = 0; b < n; b++)
      if (q.dom.visited[b])
        for (auto &op : q.blocks[b].ops)
          visit(op);
  };
  auto def = [&](const Str &id) -> Definition & { return q.defs.at(q.index.at(id)); };
  auto written = [](const Str &r, U va) { return r + "_" + std::to_string(va); };
  auto carries = [](const Definition &d) {
    return d.op == "phi" || d.op == "call.keep" || d.op == "unknown.low";
  };
  for (auto &d : q.defs)
    // CLZ renders a compiler intrinsic. Keep its result and consumers unverified.
    d.trust = d.conflict || d.op == "integer-clz" ? trustUnverified
              : d.op == "call.keep" ? trustInferred
              : q.restored.contains(d.id) ? trustInferred
              : d.op.starts_with("unknown.") ? trustUnverified : trustModeled;
  for (const auto &[id, loaded] : q.loads)
    if (loaded.inferred)
      def(id).trust = std::max<unsigned>(def(id).trust, trustInferred);
  for (bool changed = true; changed;) {
    changed = false;
    auto rely = [&](Definition &d, const Str &arg) {
      if (!arg.empty() && !immediate(arg) && def(arg).trust > d.trust) {
        d.trust = def(arg).trust;
        changed = true;
      }
    };
    for (auto &d : q.defs)
      for (const auto &arg : d.args)
        rely(d, arg);
    for (const auto &[id, loaded] : q.loads) {
      rely(def(id), loaded.value);
      for (const auto &value : loaded.overlaps)
        rely(def(id), value);
    }
  }
  std::set<U> calls;
  eachOp([&](const Op &op) {
    if (op.code != "unknown.call")
      return;
    calls.insert(op.address);
    if (const auto at = std::lower_bound(code.begin(), code.end(), op.address, [](const Ins &i, U v) { return i.va < v; });
        at != code.end() && at->va == op.address && at->direct && !at->needsRelocation)
      callees[op.address] = besteffort::calleeEntry(code, at->target, arm, abi);
  });
  auto argument = [&](const Op &op, const Str &r) -> Str {
    const auto at = std::find(op.args.begin(), op.args.end(), r);
    return at == op.args.end() ? "" : q.uses.at(op.address)[at - op.args.begin()];
  };
  auto read = [&](Str id) {
    Vec<Str> pending{std::move(id)};
    while (!pending.empty()) {
      const auto next = pending.back();
      pending.pop_back();
      if (next.empty() || immediate(next) || !q.read.insert(next).second)
        continue;
      if (const auto &d = def(next); carries(d))
        pending.insert(pending.end(), d.args.begin(), d.args.end());
    }
  };
  // Only what a printed line reads. The conservative inputs of calls and
  // returns keep values visible but say nothing about their purpose.
  eachOp([&](const Op &op) {
    if (op.code == "unknown.call") {
      for (const auto &r : op.targetReads)
        read(argument(op, r));
    } else if (op.code == "return") {
      read(q.uses.at(op.address).front());
    } else if (op.code == "unknown.intrinsic" || op.code == "memory.access" || op.code == "branch" || op.code == "branch.open") {
      for (const auto &id : q.uses.at(op.address))
        read(id);
    } else if (op.observed) {
      if (abi.known())
        read(argument(op, abi.results.front()));
    } else
      for (const auto &effect : effects(op))
        if (const auto &d = def(written(effect.dest, op.address)); d.used)
          for (const auto &id : d.args)
            read(id);
  });
  struct Argument { Str reg, id; bool likely; const char *reason; };
  std::map<U, Vec<Argument>> found;
  std::map<U, Str> untouched;
  const Names direct = q.read;
  eachOp([&](const Op &op) {
    if (op.code != "unknown.call" || !abi.known())
      return;
    auto &arguments = found[op.address];
    if (op.stackProbe) {
      const Str size = arm ? "x9" : "rax";
      if (const auto id = argument(op, size); !id.empty())
        arguments.push_back({size, id, true, "holds the frame size for the stack probe"});
      return;
    }
    enum { none, entry, possible, likely };
    struct Grades {
      Vec<int> grade;
      Vec<Str> ids;
      Vec<const char *> reasons;
      int highest = -1;
    };
    auto judge = [&](const Vec<Str> &order, bool integers) {
      Grades out;
      for (const auto &r : order) {
        const auto id = argument(op, r);
        bool set = false, shared = false, fromEntry = false, result = false, lost = false;
        Names seen;
        Vec<Str> pending;
        if (!id.empty())
          pending.push_back(id);
        while (!pending.empty()) {
          const auto next = pending.back();
          pending.pop_back();
          if (immediate(next) || !seen.insert(next).second)
            continue;
          const auto &d = def(next);
          if (d.op == "input")
            fromEntry = true;
          else if (carries(d))
            pending.insert(pending.end(), d.args.begin(), d.args.end());
          else if (calls.contains(d.va))
            (d.var == abi.results.front() ? result : lost) = true;
          else if (auto at = std::find_if(q.blocks.begin(), q.blocks.end(), [&](const Block &block) {
                     return std::any_of(block.ops.begin(), block.ops.end(), [&](const Op &o) {
                       return o.address == d.va && o.code == "unknown.clobber"; });
                   }); at != q.blocks.end())
            lost = true;
          else {
            set = true;
            shared |= direct.contains(next);
          }
        }
        const bool mixed = fromEntry || result || lost;
        int g = none;
        const char *reason = "";
        if (set && !mixed && !shared)
          g = likely, reason = "set before this call and not used for anything else";
        else if (set)
          g = possible, reason = mixed ? "set before this call on some paths only"
                                       : "set before this call but also used elsewhere";
        else if (result && !lost)
          // A loop can pass the entry value first and the previous result thereafter.
          g = possible, reason = fromEntry ? "holds its entry value or the result of an earlier call"
                                           : "still holds the result register of an earlier call";
        else if (fromEntry && !lost && !result)
          // The function uses this argument itself, so a callee may as well.
          g = integers && std::any_of(seen.begin(), seen.end(), [&](const Str &v) { return direct.contains(v); }) ? possible : entry,
          reason = g == possible ? "still holds its value from function entry, which this function uses too"
                                 : "still holds its value from function entry";
        if (g == entry && integers && callees[op.address].integers.contains(r))
          g = possible, reason = "still holds its value from function entry, and the called function reads it";
        if (g >= possible)
          out.highest = out.grade.size();
        out.grade.push_back(g);
        out.ids.push_back(id);
        out.reasons.push_back(reason);
      }
      return out;
    };
    auto integers = judge(abi.integers, true), vectors = judge(abi.vectors, false);
    if (abi.positional) {
      // One slot holds one argument, in either register. A register that was
      // set outweighs an untouched one. If both were set, neither is certain.
      integers.highest = vectors.highest = std::max(integers.highest, vectors.highest);
      for (size_t k = 0; k < abi.vectors.size(); k++) {
        int &a = integers.grade[k], &b = vectors.grade[k];
        if (a >= possible && b >= possible) {
          if (a == likely)
            integers.reasons[k] = "shares its argument slot with another register that was set";
          if (b == likely)
            vectors.reasons[k] = "shares its argument slot with another register that was set";
          a = b = possible;
        } else if (b >= possible)
          a = none;
        else
          b = none;
      }
    }
    auto emit = [&](const Vec<Str> &order, const Grades &g, bool describeRest) {
      Str first, last;
      for (int k = 0; k < (int)order.size(); k++)
        if (g.grade[k] >= possible || (g.grade[k] == entry && (k < g.highest || (describeRest && q.tailTargets.contains(op.address)))))
          arguments.push_back({order[k], g.ids[k], g.grade[k] == likely, g.reasons[k]});
        else if (describeRest && g.grade[k] == entry) {
          if (first.empty())
            first = order[k];
          last = order[k];
        }
      if (!first.empty())
        untouched[op.address] = first == last ? first : first + " to " + last;
    };
    emit(abi.integers, integers, true);
    emit(abi.vectors, vectors, false);
    // Do not treat x8 as a ninth positional argument. Require both a
    // live frame address here and a store through it in the direct callee.
    if (arm && callees[op.address].x8Store && !q.tailTargets.contains(op.address)) {
      const auto id = argument(op, "x8"), stack = argument(op, "sp");
      auto local = [&](const Str &v) {
        return !v.empty() && !immediate(v) && def(v).stack == Definition::atOffset;
      };
      if (local(id) && local(stack) && def(id).stackOffset >= def(stack).stackOffset &&
          def(id).stackOffset < 0)
        arguments.push_back({"x8", id, false, "callee stores through this frame address, possible indirect result"});
    }
    if (abi.positional) {
      auto slot = [&](const Argument &a) {
        const auto &order = a.reg.starts_with("xmm") ? abi.vectors : abi.integers;
        return std::find(order.begin(), order.end(), a.reg) - order.begin();
      };
      std::stable_sort(arguments.begin(), arguments.end(), [&](const Argument &a, const Argument &b) {
        return slot(a) < slot(b);
      });
    }
  });
  for (const auto &[va, arguments] : found)
    for (const auto &a : arguments)
      read(a.id);
  eachOp([&](Op &op) {
    if (op.code != "unknown.call")
      return;
    Vec<Str> results, kept;
    auto wanted = [&](const Str &r) {
      return r != "cmp_l" && r != "cmp_r" && q.read.contains(written(r, op.address));
    };
    for (const auto &r : abi.results)
      if (wanted(r) && std::find(op.unknownWrites.begin(), op.unknownWrites.end(), r) != op.unknownWrites.end())
        results.push_back(r);
    for (const auto &r : op.unknownWrites)
      if (wanted(r) && std::find(results.begin(), results.end(), r) == results.end())
        results.push_back(r);
    for (const auto &r : op.keptWrites)
      if (wanted(r))
        kept.push_back(r);
    auto join = [](const Vec<Str> &list) {
      Str text;
      for (const auto &s : list)
        text += (text.empty() ? "" : ", ") + s;
      return text;
    };
    Str arguments;
    auto rows = array();
    for (const auto &a : found[op.address]) {
      const Str evidence = a.likely ? "likely" : "possible";
      arguments += (arguments.empty() ? "" : ", ") + a.reg + " /* " + evidence + " */";
      [rows addObject:@{@"register" : ns(a.reg), @"evidence" : ns(evidence),
                        @"reason" : @(a.reason), @"confidence" : @"inferred"}];
    }
    // Stack arguments follow the register arguments, one expression for each.
    // The first weak sign ends the list, because the slots have no gaps.
    auto stackRows = array();
    bool more = false, copied = false;
    const auto &entry = callees[op.address];
    if (const auto it = q.outgoing.find(op.address); it != q.outgoing.end() && !op.stackProbe) {
      const Str pointer = abi.kept.contains("rsp") ? "rsp" : "sp";
      const bool full = std::all_of(abi.integers.begin(), abi.integers.end(), [&](const Str &r) {
        const auto &registers = found[op.address];
        return std::any_of(registers.begin(), registers.end(), [&](const auto &a) { return a.reg == r; }); });
      more = it->second.more;
      if (it->second.firstStores.size() > 1 && callees[op.address].firstStack && !arguments.empty()) {
        auto sites = array();
        for (U va : it->second.firstStores) [sites addObject:addr(q.shownAt(va))];
        arguments += ", *(uint64_t *)(sp) /* possible, on the stack */";
        [stackRows addObject:@{@"offset": @0, @"bytes": @8, @"evidence": @"possible",
                               @"storedAt": sites.firstObject, @"storedOnPaths": sites,
                               @"confidence": @"inferred",
                               @"reason": @"Every incoming block stores the first slot, which the callee uses."}];
      }
      // The loader identifies these variadic imports even when their
      // implementation is outside the image. A dynamic frame access can
      // make a stored pointer look like a local. Retain it as possible only.
      static const std::map<Str, size_t> formatArgs{
          {"_sscanf", 2}, {"_sprintf", 2}, {"_snprintf", 3},
          {"___sprintf_chk", 4}, {"___snprintf_chk", 5}};
      const auto format = formatArgs.find(op.import);
      const auto &given = found[op.address];
      const bool sysv = abi.name == "System V x86-64";
      copied = sysv && entry.stackObject && outgoingCopy(q, op, it->second, entry.requiredEnd);
      const bool formatted = (abi.name == "Apple ARM64" || (sysv && full)) && format != formatArgs.end() &&
          given.size() >= format->second &&
          std::equal(given.begin(), given.begin() + format->second, abi.integers.begin(),
                     [](const Argument &arg, const Str &reg) { return arg.reg == reg; });
      for (const auto &slot : it->second.slots) {
        // Only variable arguments on Apple ARM64 use the stack before the
        // registers are full. Elsewhere it could be a structure or alignment.
        const bool variable = abi.name == "Apple ARM64";
        // The address of an object can also be the address of the arguments.
        const bool formatSlot = formatted && slot.bytes == 8 && !(slot.offset % 8) && !slot.simd;
        const bool expected = copied || entry.stack || formatSlot;
        // SysV passes MEMORY-class objects on the stack independently
        // of the integer bank. Require evidence at both ends of the call.
        const bool byValue = sysv && (copied || entry.firstStack) &&
                             !(slot.offset % 8) && (slot.bytes == 8 || slot.bytes == 16);
        if ((slot.object && !expected) || (!full && !variable && !byValue) ||
            (slot.simd && !callees[op.address].firstStack)) {
          more = true;
          break;
        }
        const auto &registers = found[op.address];
        const bool last = std::any_of(registers.begin(), registers.end(), [&](const auto &a) {
          return a.reg == abi.integers.back() && a.likely; });
        const bool entryValue = slot.value.starts_with("in_");
        const bool likely = !copied && !entryValue && !slot.object && !slot.simd && ((last && (full || !byValue)) || (variable && !full));
        const Str evidence = likely ? "likely" : "possible";
        const Str place = pointer + (slot.offset ? " + " + std::to_string(slot.offset) : "");
        arguments += (arguments.empty() ? "" : ", ") + Str("*(uint") + std::to_string(8 * slot.bytes) + "_t *)(" + place +
                     ") /* " + evidence + ", on the stack */";
        [stackRows addObject:@{@"offset" : @(slot.offset), @"bytes" : @(slot.bytes), @"evidence" : ns(evidence),
                               @"storedAt" : addr(q.shownAt(slot.storedAt)), @"confidence" : @"inferred",
                               @"reason" : copied ? @"contiguous frame copy into outgoing slots and the callee addresses its incoming stack"
                                         : likely ? @"stored before this call and not used for anything else"
                                         : slot.simd ? @"the called function uses the first stack slot, which holds a scalar SIMD value"
                                         : slot.object && formatSlot ? @"stored before a variadic format call, but the slot may belong to a local object"
                                         : slot.object ? @"stored before this call, and the called function uses its stack arguments, but the slot may belong to a local object"
                                         : byValue && !full ? @"the callee uses the first stack slot and this store may pass part of an aggregate"
                                         : entryValue ? @"an entry value that was stored before this call and is not loaded by this function"
                                                      : @"stored before this call and not used for anything else, but the last argument register may not hold an argument"}];
      }
    }
    Str text = results.empty() ? "" : results.size() == 1 ? results[0] + " = " : "(" + join(results) + ") = ";
    const bool tail = q.tailTargets.contains(op.address);
    if (tail) {
      text = op.noReturn ? "" : "return ";
      more = true; // Forwarded stack slots and vector arguments are unknown.
    }
    const bool missing = !op.stackProbe && entry.stackObject && !copied &&
                         (entry.indexed || !entry.firstStack || !stackRows.count);
    if (missing) more = true;
    text += op.statement + "(" + arguments + "); /* " + op.reason;
    Str import = op.import;
    for (size_t at; (at = import.find("*/")) != Str::npos;)
      import[at] = '?';
    if (!import.empty())
      text += "; imported " + import;
    text += op.noReturn ? "; does not return, inferred from the import name" : "; target effects unresolved, ";
    if (op.noReturn) {
    } else if (abi.known()) {
      text += (op.stackProbe ? "stack probe convention inferred from the import name: " : abi.name + " convention inferred: ") + (kept.empty() ? "" : join(kept) + " kept, ") +
              "other registers a call may change, flags and memory are unknown after this";
      if (auto rest = untouched.find(op.address); rest != untouched.end())
        text += "; possible further arguments: " + rest->second + " unchanged since entry";
      if (op.stackProbe || missing) {
      } else if (!q.outgoing[op.address].known)
        text += "; stack arguments may be missing, the stack pointer is not known here";
      else if (more)
        text += "; stack arguments may be missing";
    } else
      text += "calling convention unknown: all registers, flags and memory are unknown after this";
    if (missing) text += "; stack arguments are missing, incoming object extent unknown";
    if (const auto it = q.callSites.find(op.address); it != q.callSites.end())
      text += "; " + callerText(it->second);
    op.statement = text + " */";
    q.callDetails[op.address] = @{
      @"import" : op.import.empty() ? NSNull.null : ns(op.import),
      @"returns" : op.noReturn ? @"never, inferred" : @"not known",
      @"convention" : abi.known() ? ns(abi.name) : @"unknown",
      @"arguments" : rows,
      @"stackArguments" : stackRows,
      @"stackArgumentsMayBeMissing" : @(abi.known() && !op.stackProbe && (more || !q.outgoing[op.address].known)),
      @"kept" : strings(kept),
      @"unknownResults" : strings(results),
      @"memory" : @"unknown"
    };
    if (missing) {
      NSMutableDictionary *details = [q.callDetails[op.address] mutableCopy];
      details[@"missingStackArguments"] = @{@"access": addr(*entry.stackObject), @"confidence": @"inferred",
          @"reason": @"The callee addresses the incoming stack but the object extent is unknown."};
      q.callDetails[op.address] = details;
    }
    if (arm && callees[op.address].x8Store &&
        std::any_of(found[op.address].begin(), found[op.address].end(), [](const Argument &a) { return a.reg == "x8"; })) {
      NSMutableDictionary *details = [q.callDetails[op.address] mutableCopy];
      details[@"indirectResult"] = @{@"register": @"x8", @"store": addr(*callees[op.address].x8Store),
                                      @"confidence": @"inferred"};
      q.callDetails[op.address] = details;
    }
    if (const auto it = q.callSites.find(op.address); it != q.callSites.end()) {
      NSMutableDictionary *details = [q.callDetails[op.address] mutableCopy];
      details[@"extraState"] = callerDetails(it->second);
      q.callDetails[op.address] = details;
    }
    if (tail) {
      NSMutableDictionary *details = [q.callDetails[op.address] mutableCopy];
      details[@"tail"] = @YES;
      details[@"target"] = addr(q.tailTargets.at(op.address));
      q.callDetails[op.address] = details;
    }
  });
}
// Every reachable instruction without its own line gets a stated reason.
NSArray *omittedInstructions(const Program &q, const std::set<U> &shown) {
  auto rows = array();
  for (size_t b = 0; b < q.blocks.size(); b++) {
    if (!q.dom.visited[b])
      continue;
    const auto &block = q.blocks[b];
    for (const auto &op : block.ops) {
      if (shown.contains(q.shownAt(op.address)))
        continue;
      Str kind = "unexplained", reason = "No reason recorded.", names;
      bool read = false, comparison = false;
      for (const auto &r : writes(op)) {
        read |= q.defs.at(q.index.at(r + "_" + std::to_string(op.address))).used;
        if (r == "cmp_l" || r == "cmp_r" || r == "flags")
          comparison = true;
        else
          names += (names.empty() ? "" : ", ") + r;
      }
      if (op.code == "nop") {
        kind = "no-effect";
        reason = "No architectural effect.";
      } else if (op.code == "jump") {
        kind = "folded";
        reason = "Unconditional jump, expressed by the order of the printed blocks.";
      } else if (op.code == "branch" && block.taken == block.fall) {
        kind = "folded";
        reason = "Both outcomes continue at the same block.";
      } else if ((!names.empty() || comparison) && !read) {
        kind = "dead";
        reason = names.empty() ? "The comparison result is not read before it is overwritten or the function leaves."
            : names + " is not read before it is overwritten or the function leaves.";
      }
      [rows addObject:@{@"address" : addr(op.address), @"kind" : ns(kind), @"reason" : ns(reason)}];
    }
  }
  for (size_t b = 0; b < q.blocks.size(); b++)
    if (!q.dom.visited[b] && q.beforeNoReturn[b])
      for (const auto &op : q.blocks[b].ops)
        [rows addObject:@{@"address" : addr(op.address), @"kind" : @"unreached",
                          @"reason" : @"Reached only through a call that does not return. Inferred from the import name."}];
  for (const auto &[call, rest] : q.afterNoReturn)
    for (const auto *i : rest)
      [rows addObject:@{@"address" : addr(i->va), @"kind" : @"unreached",
                        @"reason" : ns("Follows the call at " + Str([addr(call) UTF8String]) +
                                       ", which does not return. Inferred from the import name.")}];
  return rows;
}
// A storage view with explicit gaps. Packed fields preserve unaligned offsets
// without claiming the source object was packed or ended at the last access.
static NSString *recordDeclaration(NSString *type, NSArray *fields) {
  NSMutableString *out = [NSMutableString stringWithFormat:@"%@ {\n", type];
  int64_t cursor = 0;
  for (NSDictionary *field in fields) {
    const auto offset = [field[@"offset"] longLongValue];
    const auto bytes = [field[@"bytes"] unsignedIntValue];
    if (offset > cursor)
      [out appendFormat:@"    uint8_t gap_%llx[%lld];\n", (unsigned long long)cursor, offset - cursor];
    if (bytes == 16)
      [out appendFormat:@"    uint8_t %@[16];\n", field[@"name"]];
    else
      [out appendFormat:@"    %@int%u_t %@;\n", [field[@"signedness"] isEqual:@"signed"] ? @"" : @"u",
                        bytes * 8, field[@"name"]];
    cursor = offset + bytes;
  }
  [out appendString:@"} __attribute__((packed));"];
  return out;
}

// Keep integer register positions even when a preceding argument is unused.
// Implicit liveness at calls and exits is not a read by the function itself.
static NSDictionary *inferSignature(const Program &q, const besteffort::Convention &abi,
                                    NSArray *candidates, NSString *name) {
  std::map<Str, std::set<U>> reads;
  auto returnSites = array();
  bool wroteResult = true;
  for (size_t b = 0; b < q.blocks.size(); ++b) {
    if (!q.dom.visited[b]) continue;
    for (const auto &op : q.blocks[b].ops) {
      if (op.code == "return") {
        [returnSites addObject:addr(q.shownAt(op.address))];
        const auto &args = q.uses.at(op.address);
        if (args.empty() || args.front().starts_with("in_") ||
            (q.index.contains(args.front()) && q.defs.at(q.index.at(args.front())).trust == trustUnverified))
          wroteResult = false;
        continue;
      }
      if (op.code.starts_with("leave.") || op.code == "unknown.clobber" || op.code == "unknown.call")
        continue;
      for (const auto &id : q.uses.at(op.address))
        if (id.starts_with("in_") && q.read.contains(id))
          reads[id.substr(3)].insert(q.shownAt(op.address));
    }
  }
  std::map<Str, NSString *> pointers;
  for (NSDictionary *candidate in candidates)
    pointers[[candidate[@"register"] UTF8String]] = candidate[@"type"];
  auto parameters = array(), parts = array();
  bool contiguous = true;
  for (size_t k = 0; k < abi.integers.size(); ++k) {
    const auto &reg = abi.integers[k];
    if (!reads.contains(reg) && !pointers.contains(reg)) continue;
    if (parameters.count != k) contiguous = false;
    auto sites = array();
    for (U va : reads[reg]) [sites addObject:addr(va)];
    NSString *type = pointers.contains(reg) ? [pointers.at(reg) stringByAppendingString:@" *"] : @"uint64_t";
    NSString *arg = [NSString stringWithFormat:@"arg%zu", k];
    [parameters addObject:@{@"argumentIndex": @(k), @"register": ns(reg), @"name": arg,
                            @"type": type, @"readAt": sites}];
    [parts addObject:[NSString stringWithFormat:@"%@%@%@", type, pointers.contains(reg) ? @"" : @" ", arg]];
  }
  const bool vectorInput = std::any_of(abi.vectors.begin(), abi.vectors.end(),
                                      [&](const Str &v) { return reads.contains(v); });
  id prototype = NSNull.null;
  auto blockers = array();
  if (!returnSites.count) [blockers addObject:@"No ordinary return was observed."];
  else if (!wroteResult) [blockers addObject:@"The return register may be unchanged or unverified."];
  if (!parameters.count) [blockers addObject:@"No integer register inputs were established."];
  if (!contiguous) [blockers addObject:@"There are gaps in the observed argument registers."];
  if (vectorInput) [blockers addObject:@"Vector register inputs require a richer signature."];
  if (!blockers.count)
    prototype = [NSString stringWithFormat:@"uint64_t %@(%@);", name, [parts componentsJoinedByString:@", "]];
  return @{@"name": name, @"confidence": @"inferred", @"convention": ns(abi.name),
           @"parameters": parameters, @"returnRegister": ns(abi.results.front()),
           @"prototype": prototype, @"vectorInput": @(vectorInput),
           @"returnSites": returnSites, @"blockers": blockers,
           @"limitations": @[@"Integer widths and the return type are ABI carrier assumptions. Stack, hidden, unused and variadic arguments may be missing."]};
}

// Follow full-width copies and confirmed stack reloads to an entry argument.
static Str entryValue(const Program &q, Str id) {
  Names seen;
  while (q.index.contains(id) && seen.insert(id).second) {
    const auto load = q.loads.find(id);
    if (load != q.loads.end() && load->second.bytes == 8 && !load->second.inferred &&
        !load->second.value.empty()) {
      id = load->second.value;
      continue;
    }
    const auto &d = q.defs.at(q.index.at(id));
    if (d.op != "copy" || d.operationBits != 64 || d.tree || d.args.size() != 1) break;
    id = d.args.front();
  }
  return id;
}

static NSString *extensionEvidence(const besteffort::Access &access) {
  if (access.store || access.merges || access.value.empty() || access.resultBits <= access.bytes * 8)
    return @"none";
  return access.sign ? @"sign" : @"zero";
}

static NSDictionary *inferLayouts(const Program &q, const besteffort::Convention &abi, FieldNames &names) {
  struct Field {
    unsigned bytes;
    NSMutableArray *evidence;
    Vec<const besteffort::Access *> uses;
  };
  std::map<Str, std::map<int64_t, Field>> layouts;
  Names ambiguous;
  auto forwarding = array();
  for (size_t b = 0; b < q.blocks.size(); ++b) {
    if (!q.dom.visited[b]) continue;
    for (const auto &op : q.blocks[b].ops) {
      if (op.code == "unknown.call") {
        const auto &uses = q.uses.at(op.address);
        for (size_t k = 0; k < abi.integers.size(); ++k) {
          const auto reg = std::find(op.args.begin(), op.args.end(), abi.integers[k]);
          if (reg == op.args.end()) continue;
          const auto id = entryValue(q, uses.at(reg - op.args.begin()));
          if (!id.starts_with("in_")) continue;
          const auto origin = std::find(abi.integers.begin(), abi.integers.end(), id.substr(3));
          if (origin == abi.integers.end()) continue;
          [forwarding addObject:@{@"site": @(op.address), @"parameterIndex": @(k),
                                  @"argumentIndex": @(origin - abi.integers.begin())}];
        }
      }
      if (op.code != "memory.access") continue;
      for (const auto &access : op.accesses) {
        const auto &at = access.at;
        if (!access.typed || at.base.empty()) continue;
        const auto base = std::find(op.args.begin(), op.args.end(), at.base);
        if (base == op.args.end()) continue;
        Str id = q.uses.at(op.address).at(base - op.args.begin());
        id = entryValue(q, id);
        if (!id.starts_with("in_")) continue;
        const Str reg = id.substr(3);
        if (std::find(abi.integers.begin(), abi.integers.end(), reg) == abi.integers.end()) continue;
        if (!at.index.empty() || at.offset < 0 || at.offset > INT64_MAX - access.bytes) {
          ambiguous.insert(reg);
          continue;
        }
        auto &field = layouts[reg][at.offset];
        if (!field.evidence) field = {access.bytes, array()};
        if (field.bytes != access.bytes) ambiguous.insert(reg);
        field.uses.push_back(&access);
        [field.evidence addObject:@{@"address": addr(q.shownAt(op.address)),
                                    @"extension": extensionEvidence(access),
                                    @"access": access.store ? @"write" : @"read"}];
      }
    }
  }
  NSString *name = [NSString stringWithFormat:@"ghost_%llx", (unsigned long long)q.blocks.front().va];
  auto candidates = array();
  for (size_t k = 0; k < abi.integers.size(); ++k) {
    const auto &reg = abi.integers[k];
    const auto &layout = layouts[reg];
    if (layout.size() < 2 || ambiguous.contains(reg)) continue;
    auto fields = array();
    int64_t next = 0;
    for (const auto &[offset, field] : layout) {
      if (offset < next) break;
      next = offset + field.bytes;
      NSString *name = [NSString stringWithFormat:@"field_%llx", (unsigned long long)offset];
      bool sign = false, zero = false;
      for (NSDictionary *use in field.evidence) {
        sign |= [use[@"extension"] isEqual:@"sign"];
        zero |= [use[@"extension"] isEqual:@"zero"];
      }
      NSString *kind = sign && zero ? @"mixed" : sign ? @"signed" : zero ? @"unsigned" : @"unknown";
      [fields addObject:@{@"signedness": kind, @"offset": @(offset), @"bytes": @(field.bytes), @"name": name,
                          @"expression": [NSString stringWithFormat:@"arg%zu->%@", k, name],
                          @"evidence": field.evidence}];
    }
    if (fields.count != layout.size()) continue;
    for (NSDictionary *item in fields) {
      const auto &field = layout.at([item[@"offset"] longLongValue]);
      // Keep unaligned vector transfers as memcpy. Only scalar lvalues can
      // be replaced without changing the transfer or alignment assumptions.
      if (field.bytes > 8) continue;
      NSDictionary *label = @{@"expression": item[@"expression"], @"offset": item[@"offset"],
                               @"bytes": item[@"bytes"], @"register": ns(reg)};
      for (const auto *use : field.uses)
        if (!use->value.starts_with("v") && !use->value.starts_with("xmm"))
          names.emplace(use, label);
    }
    NSString *type = [NSString stringWithFormat:@"struct %@_arg%zu", name, k];
    [candidates addObject:@{@"type": type, @"declaration": recordDeclaration(type, fields),
                              @"minimumBytes": @(next), @"register": ns(reg), @"argumentIndex": @(k), @"confidence": @"inferred",
                              @"kind": @"pointer", @"fields": fields}];
  }
  return @{@"status": @"available", @"candidates": candidates, @"_forwarding": forwarding,
           @"signature": inferSignature(q, abi, candidates, name),
           @"limitations": @[@"Fixed offsets may refer to an array or buffer. Widths describe accesses, not declared types."]};
}

// Check a direct sibling transfer in the original jump graph. Stack offsets
// and saved-register reloads are only available after SSA and memory tracking.
// Leave computed jumps, unbalanced frames and ambiguous reloads unresolved.
static bool restoredTail(const Program &q, const Block &block, const Image &m,
                         bool arm, const besteffort::Convention &abi) {
  const auto &jump = *block.terminal;
  const auto &op = block.ops.back();
  const auto stub = m.importStubs.find(jump.target);
  if (op.code != "leave.jump" || !jump.direct || jump.needsRelocation ||
      jump.mnemonic != (arm ? "b" : "jmp") || jump.target == q.blocks.front().va ||
      (!m.starts.contains(jump.target) && (stub == m.importStubs.end() || stub->second.empty())) ||
      !q.conflicts.empty())
    return false;
  const auto &args = q.uses.at(op.address);
  const Str pointer = arm ? "sp" : "rsp";
  // A shrink-wrapped function may exit before setting up its frame.
  // Inspect every predecessor path to this jump, including loop backedges.
  // Stores in a disjoint path cannot have overwritten this return slot.
  const auto reaching = visit(q.pred, int(&block - q.blocks.data())) & q.dom.visited;
  bool registerOnly = true, conditional = false;
  for (size_t b = 0; b < q.blocks.size(); ++b) {
    if (!reaching[b]) continue;
    for (const auto &step : q.blocks[b].ops) {
      if (q.returnSlotWrites.contains(step.address)) return false;
      if (&step == &op) continue;
      conditional |= step.code == "branch";
      if (step.code.starts_with("unknown.") || step.code.starts_with("leave.") ||
          step.code == "opaque" || !step.accesses.empty() || step.memory != Op::Memory::none ||
          step.dest == pointer || std::find(step.args.begin(), step.args.end(), pointer) != step.args.end())
        registerOnly = false;
    }
  }
  // ARM64 leaves can dispatch directly without ever creating a frame.
  // Leave operations conservatively read all mentioned registers.
  const bool leaf = arm && std::find(op.args.begin(), op.args.end(), pointer) == op.args.end() &&
                    std::find(op.args.begin(), op.args.end(), "x30") == op.args.end() &&
                    std::none_of(q.blocks.begin(), q.blocks.end(), [](const Block &b) {
                      return std::any_of(b.ops.begin(), b.ops.end(), [](const Op &o) {
                        return o.code.starts_with("unknown.") || o.code == "leave.undecoded";
                      });
                    });
  bool balanced = false, frame = false;
  for (size_t i = 0; i < op.args.size(); ++i) {
    const Str &reg = op.args[i];
    if (reg == pointer) {
      const auto &sp = q.defs.at(q.index.at(args[i]));
      balanced = sp.stack == Definition::atOffset && sp.stackOffset == 0;
      registerOnly &= args[i] == "in_" + pointer;
      continue;
    }
    if (!abi.kept.contains(reg) && !abi.keptLow.contains(reg) && !(arm && reg == "x30"))
      continue;
    // Each reaching definition must trace back to this register at entry.
    // A loop may revisit a phi, but a cycle alone is not evidence.
    Names seen;
    Vec<Str> work{args[i]};
    bool entry = false, reloaded = false;
    while (!work.empty()) {
      Str id = work.back();
      work.pop_back();
      if (id.empty() || immediate(id)) return false;
      if (!seen.insert(id).second) continue;
      const auto &d = q.defs.at(q.index.at(id));
      if (id == "in_" + reg) {
        entry = true;
      } else if (auto it = q.loads.find(id); it != q.loads.end()) {
        const auto &load = it->second;
        if (!load.slot || *load.slot > -8 || load.bytes != 8 ||
            load.value != "in_" + reg || abi.keptLow.contains(reg)) return false;
        reloaded = entry = true;
      } else if (d.op == "call.keep" || d.op == "phi" ||
                 (d.op == "unknown.low" && abi.keptLow.contains(reg))) {
        work.insert(work.end(), d.args.begin(), d.args.end());
      } else return false;
    }
    if (!entry) return false;
    if (reg == (arm ? "x30" : "rbp")) frame = reloaded;
  }
  return leaf || (balanced && frame) || (conditional && registerOnly);
}

NSDictionary *bestEffortBody(Program &q, const Image &m, const Vec<Ins> &code, const Ins *first, const Ins *end, bool arm,
                             const besteffort::Convention &abi, bool typesOnly) {
  const int n = q.blocks.size();
  auto lower = [&] {
    lowerForBestEffort(q, m, code, first, end, arm, abi);
    q.dataflow();
    trackStack(q, m, arm);
    trackMemory(q, arm, abi);
  };
  // Rebuild from the pristine graph only if the new tail evidence changes
  // liveness. An unresolved jump conservatively reads flags and all registers.
  std::optional<Program> original;
  if (abi.known() && m.format == "Mach-O 64" && m.starts.contains(first->va) &&
      std::any_of(q.blocks.begin(), q.blocks.end(), [](const Block &b) {
        return b.taken < 0 && b.terminal->direct && b.terminal->flow == "jump";
      }))
    original = q;
  lower();
  if (original) {
    for (int b = 0; b < n; ++b)
      if (q.dom.visited[b] && restoredTail(q, q.blocks[b], m, arm, abi)) {
        const Ins &jump = *q.blocks[b].terminal;
        original->tailTargets[jump.va] = jump.target;
      }
    if (!original->tailTargets.empty()) {
      q = std::move(*original);
      lower();
    }
  }
  describeCalls(q, code, arm, abi);
  Printer printer{q};
  NSDictionary *layouts = typesOnly ? inferLayouts(q, abi, printer.fields) : nil;
  Set reachable = q.dom.visited;
  reachable.reset(n);
  const bool structured = q.checkedDispatch.empty() && printer.region(0, n) && printer.emitted == reachable;
  if (!structured) {
    printer.lines = array();
    printer.indent = 0;
    printer.shown.clear();
    printer.flat();
  }
  NSArray *omitted = omittedInstructions(q, printer.shown);
  // Blocks without a known edge have no incoming state to describe.
  for (int b = 0; b < n; b++) {
    if (q.dom.visited[b])
      continue;
    const auto &block = q.blocks[b];
    auto lo = std::lower_bound(first, end, block.va, [](const Ins &i, U v) { return i.va < v; });
    const U stop = b + 1 < n ? q.blocks[b + 1].va : UINT64_MAX;
    auto hi = std::lower_bound(lo, end, stop, [](const Ins &i, U v) { return i.va < v; });
    if (std::all_of(lo, hi, [](const Ins &i) { return i.mnemonic == "nop" || i.mnemonic == "int3"; })) {
      printer.line(block.va, "/* padding, not reached by any known edge */", "unreached");
      continue;
    }
    printer.line(block.va, "/* block_" + std::to_string(b) + " is " +
                 (q.beforeNoReturn[b] ? "reached only through a call that does not return (inferred)"
                                      : "not reached by any known edge") + ": */", "unreached", trustUnverified);
    for (auto i = lo; i != hi; ++i)
      printer.line(i->va, "/* " + i->mnemonic +
                   (i->needsRelocation ? " (operand needs relocation)" : i->operands.empty() ? "" : " " + i->operands) +
                   " */", "unreached", trustUnverified);
  }
  for (const auto &[call, rest] : q.afterNoReturn) {
    if (rest.empty() || !q.dom.visited[std::upper_bound(q.blocks.begin(), q.blocks.end(), call,
            [](U va, const Block &block) { return va < block.va; }) - q.blocks.begin() - 1])
      continue;
    printer.line(rest.front()->va, "/* not reached, the call above does not return (inferred): */", "unreached", trustUnverified);
    for (const auto *i : rest)
      printer.line(i->va, "/* " + i->mnemonic + (i->mnemonic == ".unknown" ? " " + i->bytes : i->operands.empty() ? "" : " " + i->operands) +
                   " */", "unreached", trustUnverified);
  }
  auto conflicts = array();
  for (const auto &c : q.conflicts)
    [conflicts addObject:@{@"address" : addr(c.at), @"register" : ns(c.reg), @"tracked" : @(c.found),
                           @"expected" : @(c.expected), @"source" : ns(c.source)}];
  // Declare only the names the body shows.
  Names shown;
  for (NSDictionary *row in printer.lines) {
    Str text = [row[@"text"] UTF8String];
    for (size_t open; (open = text.find("/*")) != Str::npos;) {
      const auto close = text.find("*/", open);
      text.erase(open, close == Str::npos ? Str::npos : close + 2 - open);
    }
    Str word;
    for (char c : text + " ")
      if (std::isalnum(static_cast<unsigned char>(c)) || c == '_')
        word += c;
      else if (!word.empty()) {
        shown.insert(word);
        word.clear();
      }
  }
  NSMutableArray *body = printer.lines;
  printer.lines = array();
  printer.indent = 0;
  for (const auto &r : q.variables)
    if (shown.contains(r)) {
      const Str type = r == "flags" ? "flags_t"
          : (arm ? r[0] == 'v' : r.starts_with("xmm")) ? "vector_t" : "uint64_t";
      printer.line(q.blocks[0].va, type + " " + r +
                   (q.inputs.contains(r) ? " = in_" + r : "") + ";", "variable");
    }
  [printer.lines addObjectsFromArray:body];
  NSDictionary *result = @{
    @"status" : @"available",
    @"style" : structured ? @"structured" : @"labels",
    @"convention" : abi.known() ? ns(abi.name) : @"unknown",
    @"lines" : printer.lines,
    @"omitted" : omitted,
    @"stackConflicts" : conflicts,
    @"stackChecks" : @{@"agreed" : @(q.stackAgreed), @"noUnwindInformation" : @(q.stackNoEvidence),
                       @"offsetUnknown" : @(q.stackNoOffset)},
    @"limitations" : @[
      @"Best-effort output. Names beginning with __ are operations GHOST does not model. Their results are unknown.",
      @"A label describes the translation of the line, not the value. A loaded value counts like a function input. Only the comment on a load says what it is known to hold.",
      @"Loads and stores are ordinary little-endian accesses at any alignment. Addresses inside the image are the ones recorded in the file. Only x0 or rax is shown as a return value. Other result registers are not described.",
      @"GHOST does not check that a call follows the platform convention. Registers kept across a call and call arguments are inferred. Unchanged vector registers and special conventions are not described."
    ]
  };
  if (q.callerState.active() || !q.secondResults.empty()) {
    NSMutableDictionary *annotated = [result mutableCopy];
    if (q.callerState.active()) annotated[@"extraState"] = callerDetails(q.callerState);
    NSMutableArray *limitations = [result[@"limitations"] mutableCopy];
    if (!q.secondResults.empty())
      limitations[2] = @"A second result register can also be scratch space. Its final value does not establish a return type. Loads and stores use ordinary little-endian addresses.";
    else if (!arm)
      limitations[2] = @"The return expression names rax. Other register effects are inferred from direct calls. Loads and stores use ordinary little-endian addresses.";
    else limitations[2] = @"The return expression names x0. Other observed register effects are inferred from direct references and may be incomplete. Loads and stores use ordinary little-endian addresses.";
    limitations[3] = @"Direct references can expose a private register convention. Other calls, register preservation and stack arguments are not verified.";
    annotated[@"limitations"] = limitations;
    result = annotated;
  }
  if (!layouts) return result;
  NSMutableDictionary *report = [layouts mutableCopy];
  report[@"bestEffort"] = result;
  return report;
}
} // namespace
// Only writes reaching a reachable return can supply an extra result.
// Walk predecessors separately per return, stopping each path at its
// last write. This also handles a loop with a zero-trip path.
static void omittedResults(Program &p, const Analysis &a, U start, const besteffort::Convention &abi,
                           NSArray *lines, bool arm) {
  if (!abi.known()) return;
  const auto state = arm ? besteffort::armCallerState(a, start, abi) : besteffort::sysvCallerState(a, start, abi);
  std::map<Str, std::set<Str>> assigned;
  for (NSDictionary *line in lines) {
    NSString *text = [line[@"text"] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    const Str statement = [text UTF8String];
    const auto end = statement.find(" = ");
    if (end == Str::npos || !end || end > 5) continue;
    const auto lhs = statement.substr(0, end);
    auto reg = besteffort::carrier(lhs, arm);
    assigned[reg.kind == besteffort::Carrier::value ? reg.name : lhs].insert(
        [line[@"address"] UTF8String]);
  }
  auto observed = [&](const Str &reg, U write, U read) {
    p.issue(write, "The scalar result omits " + Str(reg == "flags" ? "the condition flags" : reg) +
                   ", which is read after a direct call at " + Str([addr(read) UTF8String]));
  };
  const bool checkSecond = abi.name == "Apple ARM64" || abi.name == "System V x86-64";
  for (const auto &[reg, read] : state.consumers) {
    const U write = state.producers.at(reg);
    if (!assigned[reg].contains([addr(write) UTF8String]))
      observed(reg, write, read);
  }
  if (!checkSecond) return;
  const Str &second = abi.results[1];
  const int n = p.blocks.size();
  Vec<std::optional<U>> last(n);
  for (int b = 0; b < n; ++b) {
    if (!p.dom.visited[b]) continue;
    const auto &block = p.blocks[b];
    for (auto i = block.terminal;; --i) {
      if (std::any_of(i->writes.begin(), i->writes.end(), [&](const Str &r) {
            return !r.empty() && besteffort::carrier(r, arm).name == second;
          })) {
        last[b] = i->va;
        break;
      }
      if (i->va == block.va) break;
    }
  }
  std::set<U> missing;
  for (int exit : p.pred[n]) {
    Set seen;
    Vec<int> pending{exit};
    while (!pending.empty()) {
      const int b = pending.back();
      pending.pop_back();
      if (seen[b] || !p.dom.visited[b]) continue;
      seen.set(b);
      if (last[b]) {
        if (!assigned[second].contains([addr(*last[b]) UTF8String])) {
          missing.insert(*last[b]);
          p.secondResults[p.blocks[exit].terminal->va] = second;
        }
      } else {
        pending.insert(pending.end(), p.pred[b].begin(), p.pred[b].end());
      }
    }
  }
  // Keep existing direct-caller diagnostics and their ordering.
  if (state.producers.contains(second)) missing.erase(state.producers.at(second));
  if (missing.empty()) return;
  // Unlike private leaf conventions, the ABI carrier is known even for
  // a long callee or a join. A reader strengthens the diagnostic only.
  std::optional<U> reader;
  if (const auto refs = a.directReferences.find(start); refs != a.directReferences.end()) {
    const std::map<Str, U> written{{second, *missing.begin()}};
    for (size_t j = 0; !reader && j < std::min<size_t>(32, refs->second.size()); ++j) {
      const auto *ref = besteffort::instructionAt(a.ins, refs->second[j]);
      if (!ref || ref->flow != "call") continue;
      const U after = ref->va + ref->size;
      const auto reads = arm ? besteffort::armConsumers(a, after, written, besteffort::ArmSearch::Forward)
                             : besteffort::sysvConsumers(a, after, written);
      if (reads.contains(second)) reader = reads.at(second);
    }
  }
  for (U write : missing) {
    if (reader) observed(second, write, *reader);
    else p.issue(write, "The scalar result omits a possible second result in " + second + " written here");
  }
}
static NSDictionary *modeledSemantics(const Image &m, const Analysis &a,
                                const Function &f,
                                const std::map<U, Vec<U>> &successors,
                                bool includeBestEffort, bool typesOnly, bool hasSwitch,
                                NSDictionary *__strong &bestEffort) {
  auto first = std::lower_bound(a.ins.begin(), a.ins.end(), f.start,
                                [](auto &i, U v) { return i.va < v; });
  auto end = std::lower_bound(first, a.ins.end(), f.end,
                              [](auto &i, U v) { return i.va < v; });
  if (!f.noCode.empty())
    return @{
      @"status" : @"partial",
      @"limitations" : @[ ns("Listed start, no valid code: " + f.noCode + ".") ]
    };
  if (f.blocks.size() > blockLimit || end - first > instructionLimit)
    return @{
      @"status" : @"budget",
      @"limitations" : @[
        [NSString stringWithFormat:@"Function exceeds %d blocks or %d instructions in the semantic pass.", blockLimit, instructionLimit]
      ]
    };
  if (f.blocks.empty() || first == end)
    return @{
      @"status" : @"partial",
      @"limitations" : @[ @"No decoded basic block at this entry." ]
    };
  Program p;
  int n = f.blocks.size();
  p.succ.resize(n + 1);
  p.pred.resize(n + 1);
  std::map<U, int> indices;
  for (int i = 0; i < n; i++) {
    indices[f.blocks[i]] = i;
    p.blocks.push_back({f.blocks[i]});
  }
  // Reject inconsistent block partitions before dereferencing a terminal or
  // constructing SSA. The instruction table is ordered by virtual address.
  if (f.blocks.front() != first->va ||
      !std::is_sorted(f.blocks.begin(), f.blocks.end()) ||
      std::adjacent_find(f.blocks.begin(), f.blocks.end()) != f.blocks.end())
    return @{@"status": @"partial", @"limitations": @[@"Invalid decoded block partition."]};
  int b = 0;
  bool arm = m.arch == "arm64";
  for (auto it = first; it != end; ++it) {
    if (b + 1 < n && it->va == f.blocks[b + 1])
      b++;
    if (it->offset < m.sliceOffset ||
        it->offset - m.sliceOffset > m.file.data.size() ||
        it->size > m.file.data.size() - (it->offset - m.sliceOffset) ||
        !it->size || it->bytes.size() != 2 * it->size)
      return @{@"status": @"partial", @"limitations": @[@"Invalid instruction byte interval."]};
    auto original = m.file.range(it->offset - m.sliceOffset, it->size);
    constexpr char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < original.size(); ++i)
      if (it->bytes[2*i] != digits[original[i] >> 4] ||
          it->bytes[2*i+1] != digits[original[i] & 15])
        return @{@"status": @"partial", @"limitations": @[@"Decoded bytes differ from the input slice."]};
    p.blocks[b].ops.push_back(decode(*it, arm));
    p.blocks[b].terminal = &*it;
  }
  if (b != n - 1)
    return @{@"status": @"partial", @"limitations": @[@"Block start lacks decoded instruction evidence."]};
  auto add = [&](int from, int to) {
    if (std::find(p.succ[from].begin(), p.succ[from].end(), to) ==
        p.succ[from].end()) {
      p.succ[from].push_back(to);
      p.pred[to].push_back(from);
    }
  };
  for (int i = 0; i < n; i++) {
    auto &x = p.blocks[i];
    const auto &t = *x.terminal;
    if (auto it = successors.find(x.va); it != successors.end())
      for (U dest : it->second)
        add(i, indices.at(dest));
    if (t.direct && indices.contains(t.target))
      x.taken = indices.at(t.target);
    if (indices.contains(t.va + t.size))
      x.fall = indices.at(t.va + t.size);
    if (t.flow == "return")
      add(i, n);
  }
  p.dom = dominators(p.succ, p.pred, 0);
  p.post = dominators(p.pred, p.succ, n);
  if (arm || m.arch == "x86_64") {
    // Keep the established low-word projection for functions whose reachable
    // instructions were already covered. Widen when an operation needs it.
    auto it = first;
    for (int block = 0; block < n && !p.wide; block++) {
      for (const auto &op : p.blocks[block].ops) {
        if (p.dom.visited[block] && op.code == "opaque") {
          auto candidate = decode(*it, arm, true);
          p.wide |= candidate.code != "opaque" && candidate.valueBits == 64;
        }
        ++it;
      }
    }
    if (p.wide) {
      for (auto &block : p.blocks)
        block.ops.clear();
      b = 0;
      for (auto it = first; it != end; ++it) {
        if (b + 1 < n && it->va == f.blocks[b + 1])
          b++;
        p.blocks[b].ops.push_back(decode(*it, arm, true));
      }
    }
  }
  if ((p.dom.visited & ~p.post.visited).any())
    p.closed = false;
  if (!p.resolveFlags([&](Op &op) {
        p.issue(op.address, "Reaching flags lack a modeled producer with one width and condition family");
      })) {
    for (auto &block : p.blocks)
      for (auto &op : block.ops)
        op.flagOutput = Flags::unchanged;
  }
  if (arm)
    p.promoteStack();
  else
    p.promoteAMD64Frame();
  if (p.complete)
    p.materializeStack(m.file.big);
  if (p.complete && !arm && std::any_of(p.blocks.begin(), p.blocks.end(), [](const Block &block) {
        return std::any_of(block.ops.begin(), block.ops.end(), [](const Op &op) {
          return op.code == "setcc8" || op.code == "or8";
        });
      }))
    p.constrainByteWrites();
  auto ir = array(), trees = array(), loops = array(), ssa = array(),
       links = array(), live = array();
  for (int i = 0; i < n; i++) {
    auto &x = p.blocks[i];
    const auto &t = *x.terminal;
    if (p.dom.visited[i]) {
      if ((t.flow == "conditional" && (x.taken < 0 || x.fall < 0)) ||
          (t.flow == "jump" && x.taken < 0) ||
          (t.flow == "next" && x.fall < 0) || t.flow == "unknown" ||
          t.flow == "trap" || t.flow == "call") {
        p.closed = false;
        p.issue(t.va, "unmodeled exit or transfer");
      }
      for (int j : p.succ[i])
        if (j < n && p.dom.paths[i][j])
          p.loops[j] |= naturalLoop(j, i, p.pred, p.dom);
    }
    for (auto &o : x.ops) {
      if (p.dom.visited[i] && o.code == "opaque")
        p.issue(o.address, o.reason);
      const auto &instruction = *std::lower_bound(first, end, o.address,
          [](const Ins &i, U va) { return i.va < va; });
      NSMutableDictionary *row = [@{
        @"address" : addr(o.address),
        @"fileOffset" : addr(instruction.offset),
        @"bytes" : ns(instruction.bytes),
        @"block" : addr(x.va),
        @"op" : ns(o.code),
        @"decoded" :
            ns(instruction.mnemonic),
        @"writes" : strings(writes(o)),
        @"operands" : strings(o.args),
        @"predicate" : ns(o.relation),
        @"flags" : o.flagOutput != Flags::unchanged ? ns(flagKind(o.flagOutput))
        : o.flagsClobbered ? @"unresolved arithmetic flags"
        : o.code == "compare" ? @"comparison operands"
                              : @"unchanged or outside model",
        @"valueBits" : o.code == "opaque" ? NSNull.null : @(o.valueBits),
        @"displacement" : @(o.displacement),
        @"memory" : o.stackOperand >= 0 || stackLoad(o.code) || o.code == "assemble.bytes"
            ? (o.valueBits == 64 ? @"read eight bytes from local stack storage"
                                  : @"read four bytes from local stack storage")
        : stackStore(o.code) || o.code == "store.bytes"
            ? (o.valueBits == 64 ? @"write eight bytes to local stack storage"
                                  : @"write four bytes to local stack storage")
        : o.code == "opaque"  ? @"unknown"
                              : @"unmodeled ABI return or register-only",
        @"reachable" : @(p.dom.visited.test(i))
      } mutableCopy];
      if (o.frameOffset) {
        row[@"memoryAccess"] = @{
          @"object" : @"local-stack",
          @"entryRelativeOffset" : @(*o.frameOffset),
          @"bytes" : @(o.valueBits / 8),
          @"endian" : m.file.big ? @"big" : @"little",
          @"access" : stackStore(o.code) || o.code == "store.bytes" ? @"write" : @"read",
          @"representation" : p.byteStack ? @"byte-ssa" : @"slot-ssa"
        };
      }
      if (o.flagOutput != Flags::unchanged || o.code == "or8" || !o.storedBytes.empty()) {
        auto output = array();
        for (const auto &effect : effects(o))
          [output addObject:@{@"destination" : ns(effect.dest),
                              @"op" : ns(effect.code),
                              @"operands" : strings(effect.args),
                              @"valueBits" : @(effect.bits)}];
        row[@"writeEffects"] = output;
      }
      if (consumesFlags(o) && o.flagInput != Flags::unchanged) {
        row[@"predicateFlags"] = ns(flagKind(o.flagInput));
        row[@"predicateBits"] = @(o.predicateBits);
        row[@"predicateArchitecture"] = o.armCondition ? @"arm64" : @"x86";
      }
      [ir addObject:row];
    }
  }
  for (int i = 0; i < n; i++) {
    auto parent = [&](int j) -> id {
      return j < 0 ? NSNull.null : j == n ? @"exit" : addr(f.blocks[j]);
    };
    [trees addObject:@{
      @"address" : addr(f.blocks[i]),
      @"reachable" : @(p.dom.visited.test(i)),
      @"idom" : parent(p.dom.parent[i]),
      @"ipostdom" : p.closed ? parent(p.post.parent[i]) : NSNull.null
    }];
  }
  for (auto &[h, members] : p.loops) {
    auto body = array(), latches = array();
    for (int i = 0; i < n; i++)
      if (members[i]) {
        [body addObject:addr(f.blocks[i])];
        if (std::find(p.succ[i].begin(), p.succ[i].end(), h) != p.succ[i].end())
          [latches addObject:addr(f.blocks[i])];
      }
    [loops addObject:@{
      @"header" : addr(f.blocks[h]),
      @"members" : body,
      @"latches" : latches
    }];
  }
  NSMutableArray *code = array();
  Str style = "partial";
  if (p.complete) {
    p.dataflow();
    if (auto load = p.uninitializedStackLoad())
      p.issue(*load, "Stack storage may be read before initialization");
    if (p.inputs.contains("cmp_l") || p.inputs.contains("cmp_r"))
      p.issue(f.start, "incoming flags have no modeled comparison");
    for (auto &d : p.defs) {
      [ssa addObject:@{
        @"id" : ns(d.id),
        @"address" : addr(d.va),
        @"op" : ns(d.op),
        @"register" : ns(d.var),
        @"operands" : strings(d.args),
        @"predecessors" : strings(d.incoming),
        @"width" : @(p.width(d.var)),
        @"operationBits" : @(d.operationBits),
        @"constant" : d.state != Definition::constant ? NSNull.null
        : p.width(d.var) == 64                        ? addr(d.value)
                                                      : @(d.value),
        @"live" : @(d.used)
      }];
      for (auto &arg : d.args)
        if (!immediate(arg))
          [links addObject:@{
            @"definition" : ns(arg),
            @"user" : ns(d.id),
            @"address" : addr(d.va)
          }];
    }
    for (int i = 0; i < n; i++)
      if (p.dom.visited[i]) {
        auto &block = p.blocks[i];
        [live addObject:@{
          @"address" : addr(block.va),
          @"in" : strings(block.liveIn),
          @"out" : strings(block.liveOut)
        }];
        for (auto &o : block.ops)
          if (o.code == "branch" || o.code == "return")
            for (auto &arg : p.uses[o.address])
              if (!immediate(arg))
                [links addObject:@{
                  @"definition" : ns(arg),
                  @"user" : ns(o.code),
                  @"address" : addr(o.address)
                }];
      }
    if (p.complete) {
      Printer printer{p};
      printer.prologue();
      bool ok = printer.region(0, n);
      Set reachable = p.dom.visited;
      reachable.reset(n);
      if (!ok || printer.emitted != reachable) {
        printer.lines = array();
        printer.indent = 0;
        printer.prologue();
        printer.flat();
        style = "labels";
      } else
        style = "structured";
      code = printer.lines;
    }
    if (p.complete && (arm || m.arch == "x86_64")) {
      omittedResults(p, a, f.start, besteffort::callingConvention(m.arch, m.format), code, arm);
      if (!p.complete) {
        code = array();
        style = "partial";
      }
    }
  }
  // SCCs of the observed graph include unreachable islands but exclude the
  // virtual exit.
  auto components = array();
  Set grouped;
  for (int i = 0; i < n; i++) {
    if (grouped[i])
      continue;
    Set component = visit(p.succ, i) & visit(p.pred, i);
    component.reset(n);
    grouped |= component;
    auto members = array();
    for (int j = 0; j < n; j++)
      if (component[j])
        [members addObject:addr(p.blocks[j].va)];
    bool self =
        std::find(p.succ[i].begin(), p.succ[i].end(), i) != p.succ[i].end();
    [components addObject:@{
      @"members" : members,
      @"cyclic" : @(self || component.count() > 1),
      @"reachable" : @(p.dom.visited.test(i))
    }];
  }
  if ((typesOnly || (includeBestEffort && !p.complete)) && (arm || m.arch == "x86_64")) {
    // Layouts, prototypes and one-hop parameter hints share the same graph.
    // A candidate case can make a load or call appear reachable. Keep this
    // graph for presentation only until those paths are independently known.
    if (typesOnly && !p.complete && hasSwitch)
      return @{@"status": @"unavailable",
               @"reason": @"Unverified switch destinations cannot establish a function signature or layout."};
    Program q;
    q.succ = p.succ;
    q.pred = p.pred;
    q.beforeNoReturn = p.dom.visited;
    q.secondResults = p.secondResults;
    for (const auto &block : p.blocks) {
      Block copy{block.va};
      copy.terminal = block.terminal;
      copy.taken = block.taken;
      copy.fall = block.fall;
      q.blocks.push_back(std::move(copy));
    }
    const auto abi = besteffort::callingConvention(m.arch, m.format);
    if (typesOnly && !abi.known())
      return @{@"status": @"unavailable", @"reason": @"Unknown calling convention."};
    if (arm && !p.complete && abi.known()) {
      q.callerState = besteffort::armCallerState(a, f.start, abi, {}, besteffort::ArmSearch::Forward);
      for (auto i = first; i != end; ++i)
        if (i->direct && !i->needsRelocation && (i->mnemonic == "bl" || i->mnemonic == "b") &&
            (i->target < f.start || i->target >= f.end)) {
          auto state = besteffort::armCallerState(a, i->target, abi, i->va, besteffort::ArmSearch::Forward);
          if (state.active()) q.callSites.emplace(i->va, std::move(state));
        }
    }
    if (!p.complete && abi.name == "System V x86-64") {
      q.callerState = besteffort::sysvCallerState(a, f.start, abi);
      for (auto i = first; i != end; ++i)
        if (i->direct && !i->needsRelocation && i->flow == "call" && (i->target < f.start || i->target >= f.end)) {
          auto state = besteffort::sysvCallerState(a, i->target, abi, i->va);
          if (state.active()) q.callSites.emplace(i->va, std::move(state));
        }
    }
    bestEffort = bestEffortBody(q, m, a.ins, &*first, &*first + (end - first), arm, abi, typesOnly);
    if (typesOnly) return bestEffort;
  }
  id digest = NSNull.null;
  if (p.complete) {
    // Keep register identities, constants, predicates and successor direction.
    // Only compare this projection within one ISA. Addresses are deliberately
    // absent.
    Str encoding =
        (p.wide ? "scalar-cfg-v2/" : "scalar-cfg-v1/") + m.arch + "\n";
    for (int i = 0; i < n; i++) {
      if (!p.dom.visited[i])
        continue;
      const auto &block = p.blocks[i];
      encoding += "block " + std::to_string(i) + "\n";
      for (const auto &op : block.ops) {
        if (op.code == "nop")
          continue;
        encoding += op.code + " " + op.dest + " " + op.relation + " " +
                    std::to_string(op.displacement);
        if (p.wide)
          encoding += " " + std::to_string(op.valueBits);
        if (op.flagOutput != Flags::unchanged ||
            (op.flagInput != Flags::unchanged && op.flagInput != Flags::subtract))
          encoding += " flags=" + flagKind(op.flagOutput) + "/" +
                      flagKind(op.flagInput);
        if (op.code == "select" || op.code == "setcc8")
          encoding += " predicateWidth=" + std::to_string(op.predicateBits);
        if (op.code == "or8")
          encoding += op.preserveUpper ? " preserves-upper" : " upper-unused";
        if (op.code == "store.bytes")
          for (const auto &cell : op.storedBytes)
            encoding += " " + cell;
        for (const auto &operand : op.args)
          encoding += " " + operand;
        encoding += "\n";
      }
      encoding += "edges " + std::to_string(block.taken) + " " +
                  std::to_string(block.fall) + "\n";
    }
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(encoding.data(), static_cast<CC_LONG>(encoding.size()), hash);
    auto value = [NSMutableString string];
    for (auto c : hash)
      [value appendFormat:@"%02x", c];
    digest = value;
  }
  return @{
    @"version" : @2,
    @"instructionEvidenceVersion" : @1,
    @"architecture" : ns(m.arch),
    @"components" : components,
    @"normalizedDigest" : digest,
    @"status" : p.complete ? @"modeled" : @"partial",
    @"valueBits" : @(p.wide ? 64 : 32),
    @"scope" : p.wide
        ? @"64-bit integer return and register flow on observed direct edges"
        : @"low 32-bit integer return and register flow on observed direct "
          @"edges",
    @"style" : ns(style),
    @"controlModel" : p.closed ? @"closed-direct-graph" : @"open-or-unresolved",
    @"memoryModel" : !p.complete ? @"partial" : p.byteStack ? @"local-byte-ssa" :
        std::any_of(p.blocks.begin(), p.blocks.end(), [](const Block &block) {
          return std::any_of(block.ops.begin(), block.ops.end(),
                             [](const Op &op) { return op.frameOffset.has_value(); });
        }) ? @"local-slot-ssa" : @"register-projection",
    @"inputs" : strings(p.inputs),
    @"ir" : ir,
    @"ssa" : ssa,
    @"references" : links,
    @"liveness" : live,
    @"dominators" : trees,
    @"loops" : loops,
    @"lines" : code,
    @"diagnostics" : p.diagnostics,
    @"limitations" : @[
      @"Source-level types, floating point, memory outside confined initialized stack storage, exceptions and indirect destinations remain unresolved."
    ]
  };
}
NSDictionary *functionSemantics(const Image &m, const Analysis &a,
                                const Function &f,
                                const std::map<U, Vec<U>> &successors,
                                bool includeBestEffort, NSArray *switches, bool typesOnly) {
  NSDictionary *bestEffort = nil;
  NSDictionary *result = modeledSemantics(m, a, f, successors,
                                          includeBestEffort, typesOnly, switches.count != 0, bestEffort);
  if (typesOnly) return result;
  if (!includeBestEffort || [result[@"status"] isEqual:@"modeled"])
    return result;
  if (!bestEffort) {
    const bool supported = m.arch == "arm64" || m.arch == "x86_64";
    bestEffort = @{
      @"status" : @"unavailable",
      @"reason" : supported ? [result[@"limitations"] firstObject]
                            : @"Best-effort output covers ARM64 and x86-64 only."
    };
  }
  NSMutableDictionary *output = [result mutableCopy];
  NSMutableDictionary *view = [bestEffort mutableCopy];
  // Carry the CFG evidence into single-function output. Keep missing cases
  // null and the jump unverified even when all observed targets are local.
  if (switches.count && view[@"lines"]) {
    NSMutableDictionary *dispatch = [NSMutableDictionary dictionary];
    for (NSDictionary *table in switches)
      dispatch[table[@"dispatch"]] = table;
    NSMutableArray *lines = [view[@"lines"] mutableCopy];
    for (NSUInteger i = 0; i < lines.count; ++i) {
      NSDictionary *line = lines[i];
      NSDictionary *table = dispatch[line[@"address"]];
      if (!table || ![line[@"ir"] isEqual:@"leave.jump"]) continue;
      NSMutableDictionary *row = [line mutableCopy];
      row[@"switch"] = table;
      if ([line[@"text"] hasPrefix:@"switch ("]) row[@"checkedDispatch"] = @YES;
      row[@"why"] = @"The table identifies candidate destinations. The indirect jump remains unverified.";
      lines[i] = row;
    }
    view[@"lines"] = lines;
  }
  output[@"bestEffort"] = view;
  return output;
}
