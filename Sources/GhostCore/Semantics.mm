#include "Semantics.hpp"
#include "Flow.hpp"
#include "IntegerExpression.hpp"
#include "RegisterEffects.hpp"
#include <CommonCrypto/CommonDigest.h>
#include <bit>
#include <functional>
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
struct Block {
  U va;
  Vec<Op> ops;
  const Ins *terminal = nullptr;
  Names gen, kill, liveIn, liveOut;
  Versions last;
  int taken = -1, fall = -1;
  Str trailer; // Best-effort note after the last statement.
};
struct Definition {
  Str id, op, var;
  U va;
  Vec<Str> args;
  Vec<Str> incoming;
  unsigned operationBits;
  enum State { bottom, constant, unknown } state = bottom;
  U value = 0;
  bool used = false;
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
      constexpr unsigned unresolved = 1;
      auto flagState = [](const Op &op) {
        const auto kind = op.code == "compare" ? Flags::subtract : op.flagOutput;
        const auto bits = op.flagBits ? op.flagBits : op.valueBits;
        return 1u << (1 + (static_cast<unsigned>(kind) - 1) * 3 +
                      (bits == 8 ? 0 : bits == 32 ? 1 : 2));
      };
      Vec<unsigned> flagsOut(n, 0);
      auto incoming = [&](int block) {
        unsigned flags = block == 0 ? unresolved : 0;
        for (int from : pred[block])
          if (dom.visited[from])
            flags |= flagsOut[from];
        return flags;
      };
      auto update = [&](const Op &op, unsigned flags) {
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
              if (flags > unresolved && std::has_single_bit(flags)) {
                const unsigned code = std::countr_zero(flags) - 1;
                op.flagInput = static_cast<Flags>(code / 3 + 1);
                op.predicateBits = std::array{8u, 32u, 64u}[code % 3];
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
        for (auto &r : op.args)
          if (!immediate(r)) {
            variables.insert(r);
            if (!b.kill.contains(r))
              b.gen.insert(r);
          }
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
        Names out, in = b.gen;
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
        }
        for (const auto &r : writes(op))
          env[r] = r + "_" + std::to_string(op.address);
      }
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
      value = truncate(value, d.operationBits);
      if (d.state != state ||
          (state == Definition::constant && d.value != value)) {
        d.state = state;
        d.value = value;
        queue.insert(queue.end(), users[i].begin(), users[i].end());
      }
    }
    Vec<Str> needed;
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
struct Printer {
  const Program &p;
  NSMutableArray *lines = array();
  Set emitted;
  int indent = 0;
  void line(U va, Str text, Str ir) {
    [lines addObject:@{
      @"address" : addr(va),
      @"text" : ns(Str(indent * 2, ' ') + text),
      @"ir" : ns(ir)
    }];
  }
  void statements(int i) {
    for (auto &op : p.blocks[i].ops) {
      if (!op.statement.empty()) {
        line(op.address, op.statement, op.code);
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
        line(op.address, "return " + v + ";", Str("return") + suffix);
        continue;
      }
      for (const auto &effect : effects(op)) {
        const auto &d = p.defs.at(p.index.at(
            effect.dest + "_" + std::to_string(op.address)));
        if (!d.used)
          continue;
        const auto &opcode = effect.code;
        if (opcode == "unknown.write") {
          line(op.address, effect.dest + " = __unknown(); /* written by the branch below */", opcode);
          continue;
        }
        if (opcode == "unknown.flags") {
          Str sources;
          for (const auto &source : effect.args)
            sources += (sources.empty() ? "" : ", ") + cValue(source, bits);
          line(op.address, "flags = __flags_" + op.code + "(" + sources + ");",
               opcode);
          continue;
        }
        auto arg = [&](size_t i) { return cValue(effect.args[i], effect.bits); };
        Str expression = arg(0);
        const auto tree = integerExpression(effect);
        if (d.state == Definition::constant)
          expression = cLiteral(d.value, bits);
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
        if (p.wide && bits == 32)
          expression = widthCast(expression, bits);
        line(op.address, effect.dest + " = " + expression + ";", opcode + suffix);
        if (tree) {
          NSMutableDictionary *statement = [lines.lastObject mutableCopy];
          statement[@"expressionDefinition"] = ns(d.id);
          statement[@"expressionBits"] = @(tree->bits);
          lines[lines.count - 1] = statement;
        }
      }
    }
    if (const auto &b = p.blocks[i];
        !b.trailer.empty() && b.ops.back().code != "branch.open")
      line(b.ops.back().address, b.trailer, "unresolved");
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
               "} while (" + (taken ? pred : "!(" + pred + ")") + ");", "loop");
        } else {
          line(b.va, "while (1) {", "loop");
          indent++;
          statements(i);
          line(op.address,
               "if (" + (taken ? "!(" + pred + ")" : pred) + ") break;",
               "branch");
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
          line(op.address, "if (" + (negate ? "!(" + predicate + ")" : predicate) + ") {", "branch");
          ++indent;
          if (!region(negate ? b.fall : b.taken, merge))
            return false;
          --indent;
          line(op.address, "}", "branch");
          i = merge;
          continue;
        }
        line(op.address, "if (" + condition(op) + ") {", "branch");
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
  static bool leaves(const Op &op) { return op.code.starts_with("leave."); }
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
               "branch");
        if (op.code == "branch.open" && !b.trailer.empty())
          line(op.address, b.trailer, "unresolved");
        if (op.code == "branch")
          line(op.address,
               "if (" + condition(op) + ") goto block_" +
                   std::to_string(b.taken) + ";",
               "branch");
        const int next = op.code == "jump" ? b.taken : b.fall;
        if (op.code != "return" && !(p.bestEffort && (next < 0 || leaves(op))))
          line(op.address,
               "goto block_" +
                   std::to_string(next) + ";",
               "jump");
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
// Copy of a partially modeled function in which every operation outside the
// model has explicit unknown results. It shares the block graph only.
void lowerForBestEffort(Program &q, const Ins *it, const Ins *end, bool arm) {
  const int n = q.blocks.size();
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
    return i.mnemonic == ".unknown" ? "undecoded bytes " + i.bytes
           : i.needsRelocation     ? i.mnemonic + " (operand needs relocation)"
           : i.operands.empty()    ? i.mnemonic
                                   : i.mnemonic + " " + i.operands;
  };
  auto join = [](const Vec<Str> &list) {
    Str text;
    for (const auto &s : list)
      text += (text.empty() ? "" : ", ") + s;
    return text;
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
    next.unknownWrites = registers.writes;
    const auto results = join(registers.writes);
    next.statement =
        (registers.writes.empty() ? ""
         : registers.writes.size() == 1 ? results + " = "
                                        : "(" + results + ") = ") +
        "__" + safe(i.mnemonic) + "(" + join(registers.reads) + "); /* " +
        source(i) + " */";
    unknownFlags(next.unknownWrites);
    op = next;
  };
  for (int b = 0; b < n; b++) {
    auto &block = q.blocks[b];
    const U stop = b + 1 < n ? q.blocks[b + 1].va : UINT64_MAX;
    block.ops.clear();
    for (; it != end && it->va < stop; ++it) {
      const auto &i = *it;
      at[i.va] = &i;
      auto op = decode(i, arm, true);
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
        if (op.code != "return")
          leave("return", "return /* value unresolved */;" + comment);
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
        op.statement = "__call(); /* " + source(i) +
            "; target effects unresolved, all registers, flags and memory are unknown after this */";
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
      } else if (op.code == "opaque" || op.code.starts_with("frame.") ||
                 stackLoad(op.code) || stackStore(op.code) || op.stackOperand >= 0) {
        intrinsic(op);
      }
      op.definesFlags = op.unknownWrites.empty() && op.statement.empty() &&
                        op.predicateText.empty() &&
                        (op.code == "compare" || op.flagsClobbered ||
                         op.flagOutput != Flags::unchanged);
      block.ops.push_back(std::move(op));
    }
  }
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
    if (op.code == "leave.jump" && i.indirectOperand && q.succ[b].empty())
      for (int to = 0; to < n; to++)
        edge(b, to);
    if (op.code == "leave.jump" ? i.indirectOperand || q.succ[b].empty()
                                : op.code.starts_with("leave.") || op.code == "branch.open")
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
  for (bool changed = true; changed;) {
    changed = false;
    q.resolveFlags([&](Op &op) {
      changed = true;
      if (op.code == "branch" || op.code == "branch.open") {
        op.args = {"flags"};
        op.predicateText = "__cond_" + safe(at.at(op.address)->mnemonic) + "(flags)";
      } else
        intrinsic(op);
    });
  }
  // Only registers mentioned elsewhere in the function can be observed.
  Names mentioned;
  for (auto &block : q.blocks)
    for (auto &op : block.ops) {
      for (const auto &a : op.args)
        if (!immediate(a)) mentioned.insert(a);
      for (const auto &w : writes(op)) mentioned.insert(w);
    }
  for (auto &block : q.blocks)
    for (auto &op : block.ops) {
      const bool clobber = op.code == "unknown.clobber" || op.code == "unknown.call";
      if (!clobber && (op.code.compare(0, 6, "leave.") || op.code == "leave.trap"))
        continue;
      for (const auto &r : mentioned) {
        if (clobber && std::find(op.unknownWrites.begin(), op.unknownWrites.end(), r) ==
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
NSDictionary *bestEffortBody(Program &q, const Ins *first, const Ins *end, bool arm) {
  const int n = q.blocks.size();
  lowerForBestEffort(q, first, end, arm);
  q.dataflow();
  Printer printer{q};
  Set reachable = q.dom.visited;
  reachable.reset(n);
  const bool structured = printer.region(0, n) && printer.emitted == reachable;
  if (!structured) {
    printer.lines = array();
    printer.indent = 0;
    printer.flat();
  }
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
    printer.line(block.va, "/* block_" + std::to_string(b) + " is not reached by any known edge: */", "unreached");
    for (auto i = lo; i != hi; ++i)
      printer.line(i->va, "/* " + i->mnemonic +
                   (i->needsRelocation ? " (operand needs relocation)" : i->operands.empty() ? "" : " " + i->operands) +
                   " */", "unreached");
  }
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
  return @{
    @"status" : @"available",
    @"style" : structured ? @"structured" : @"labels",
    @"lines" : printer.lines,
    @"limitations" : @[
      @"Best-effort output. Names beginning with __ are operations GHOST does not model. Their results are unknown.",
      @"Memory contents are never assumed. Only x0 or rax is shown as a return value. Other result registers are not described."
    ]
  };
}
} // namespace
static NSDictionary *modeledSemantics(const Image &m, const Analysis &a,
                                const Function &f,
                                const std::map<U, Vec<U>> &successors,
                                bool includeBestEffort,
                                NSDictionary *__strong &bestEffort) {
  auto first = std::lower_bound(a.ins.begin(), a.ins.end(), f.start,
                                [](auto &i, U v) { return i.va < v; });
  auto end = std::lower_bound(first, a.ins.end(), f.end,
                              [](auto &i, U v) { return i.va < v; });
  if (f.blocks.size() > blockLimit || end - first > 512)
    return @{
      @"status" : @"budget",
      @"limitations" : @[
        @"Function exceeds 128 blocks or 512 instructions in the semantic pass."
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
  if (includeBestEffort && !p.complete && (arm || m.arch == "x86_64")) {
    Program q;
    q.succ = p.succ;
    q.pred = p.pred;
    for (const auto &block : p.blocks) {
      Block copy{block.va};
      copy.terminal = block.terminal;
      copy.taken = block.taken;
      copy.fall = block.fall;
      q.blocks.push_back(std::move(copy));
    }
    bestEffort = bestEffortBody(q, &*first, &*first + (end - first), arm);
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
                                bool includeBestEffort) {
  NSDictionary *bestEffort = nil;
  NSDictionary *result = modeledSemantics(m, a, f, successors,
                                          includeBestEffort, bestEffort);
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
  output[@"bestEffort"] = [bestEffort mutableCopy];
  return output;
}
