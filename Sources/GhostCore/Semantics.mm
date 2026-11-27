#include "Semantics.hpp"
#include "Flow.hpp"
#include "ScalarIR.hpp"
#include <CommonCrypto/CommonDigest.h>
#include <functional>
#include <optional>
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
  std::map<int, unsigned> stackSlots;
  bool wide = false;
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
    return wide && (!var.starts_with("stack_") || var.ends_with("_u64")) ? 64 : 32;
  }
  bool bindStackSlot(Op &op, int offset) {
    const unsigned bytes = op.valueBits / 8;
    const auto next = stackSlots.lower_bound(offset);
    if (next != stackSlots.end() && next->first == offset &&
        next->second == bytes) {
      // An exact access to an existing object keeps the same SSA variable.
    } else if ((next != stackSlots.end() && next->first < offset + int(bytes)) ||
               (next != stackSlots.begin() &&
                std::prev(next)->first + int(std::prev(next)->second) > offset)) {
      issue(op.address, "Overlapping stack accesses require a byte-level alias model");
      return false;
    } else {
      stackSlots.emplace_hint(next, offset, bytes);
    }
    Str slot = "stack_" + std::to_string(-offset);
    if (bytes == 8)
      slot += "_u64";
    if (stackLoad(op.code))
      op.args = {slot};
    else if (stackStore(op.code))
      op.dest = slot;
    else
      op.args.push_back(slot);
    return true;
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
                   op.code == "frame.add32") {
          if (stage != 2) {
            fail();
            return;
          }
          if (!bindStackSlot(op, op.displacement - 8))
            return;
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
          if (!bindStackSlot(op, static_cast<int>(off)))
            return;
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
        auto out = writes(op);
        for (size_t k = 0; k < out.size(); k++) {
          auto &r = out[k];
          Str id = r + "_" + std::to_string(op.address);
          if (op.code == "compare")
            definition(id, "copy", r, op.address, {args[k]}, {}, op.valueBits);
          else
            definition(id, op.code, r, op.address, args, {}, op.valueBits);
          env[r] = id;
        }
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
      auto state = d.op == "input" ? Definition::unknown : Definition::bottom;
      U value = 0;
      Vec<U> args;
      for (auto &s : d.args) {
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
      if (state == Definition::constant && extension(d.op)) {
        auto sign = signBit(extensionBits(d.op));
        value &= sign * 2 - 1;
        if (d.op.starts_with("s"))
          value = (value ^ sign) - sign;
      }
      if (state == Definition::constant &&
          (d.op == "address.low32" || d.op == "address.u64"))
        value = args[0] + args[1] * args[2] + args[3];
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
        if (op.code == "return" || op.code == "branch") {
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
      const auto bits = op.valueBits;
      const auto suffix = bits == 64 ? ".u64" : ".u32";
      auto arg = [&](size_t i) { return cValue(op.args[i], bits); };
      auto out = writes(op);
      if (out.empty()) {
        if (op.code == "return") {
          Str v = op.args.front();
          auto &defs = p.uses.at(op.address);
          const auto &d = p.defs.at(p.index.at(defs[0]));
          if (d.state == Definition::constant)
            v = bits == 64 ? cLiteral(d.value, bits) : std::to_string(d.value);
          line(op.address, "return " + v + ";", Str("return") + suffix);
        }
        continue;
      }
      if (op.code == "compare") {
        for (int k = 0; k < 2; k++)
          if (p.defs[p.index.at(out[k] + "_" + std::to_string(op.address))]
                  .used)
            line(op.address,
                 out[k] + " = " + (p.wide && bits == 32 ? "(uint32_t)" : "") +
                     arg(k) + ";",
                 Str("copy") + suffix);
      } else {
        auto &d =
            p.defs[p.index.at(op.dest + "_" + std::to_string(op.address))];
        if (!d.used)
          continue;
        Str expression = arg(0);
        if (d.state == Definition::constant)
          expression = cLiteral(d.value, bits);
        else if (extension(op.code)) {
          auto sign = signBit(extensionBits(op.code));
          expression =
              "(" + expression + " & " + cLiteral(sign * 2 - 1, bits) + ")";
          if (op.code.starts_with("s"))
            expression = "((" + expression + " ^ " + cLiteral(sign, bits) +
                         ") - " + cLiteral(sign, bits) + ")";
        } else if (op.code == "address.low32" || op.code == "address.u64")
          expression =
              arg(0) + " + " + arg(1) + " * " + arg(2) + " + " + arg(3);
        else if (op.code == "insert16")
          expression = "(" + arg(0) + " & ~(" + cLiteral(0xffff, bits) +
                       " << " + arg(2) + ")) | (" + arg(1) + " << " + arg(2) +
                       ")";
        else if (op.code == "ashr") {
          auto sign = cLiteral(signBit(bits), bits);
          auto source = bits == 32 && p.wide ? "(uint32_t)" + arg(0) : arg(0);
          expression = "((" + source + " ^ " + sign + ") >> " + arg(1) +
                       ") - (" + sign + " >> " + arg(1) + ")";
        } else if (op.args.size() == 2)
          expression =
              (p.wide && bits == 32 && op.code == "shr" ? "(uint32_t)" : "") +
              expression + " " + binary(op.code) + " " + arg(1);
        if (p.wide && bits == 32)
          expression = "(uint32_t)(" + expression + ")";
        line(op.address, op.dest + " = " + expression + ";", op.code + suffix);
      }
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
        auto pred = condition(op, p.wide);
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
        line(op.address, "if (" + condition(op, p.wide) + ") {", "branch");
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
  void flat() {
    for (int i = 0; i < (int)p.blocks.size(); i++)
      if (p.dom.visited[i]) {
        auto &b = p.blocks[i];
        auto &op = b.ops.back();
        line(b.va, "block_" + std::to_string(i) + ":", "label");
        statements(i);
        if (op.code == "branch")
          line(op.address,
               "if (" + condition(op, p.wide) + ") goto block_" +
                   std::to_string(b.taken) + ";",
               "branch");
        if (op.code != "return")
          line(op.address,
               "goto block_" +
                   std::to_string(op.code == "jump" ? b.taken : b.fall) + ";",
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
} // namespace
NSDictionary *functionSemantics(const Image &m, const Analysis &a,
                                const Function &f,
                                const std::map<U, Vec<U>> &successors) {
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
  int b = 0;
  bool arm = m.arch == "arm64";
  for (auto it = first; it != end; ++it) {
    if (b + 1 < n && it->va == f.blocks[b + 1])
      b++;
    p.blocks[b].ops.push_back(decode(*it, arm));
    p.blocks[b].terminal = &*it;
  }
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
  // A condition derived from flags needs a comparison of the same width on
  // every incoming path. Track possible reaching flag widths to a fixed point.
  constexpr unsigned unresolvedFlags = 1, narrowFlags = 2, wideFlags = 4;
  Vec<unsigned> flagsOut(n, 0);
  auto incomingFlags = [&](int block) {
    unsigned flags = block == 0 ? unresolvedFlags : 0;
    for (int from : p.pred[block])
      if (p.dom.visited[from])
        flags |= flagsOut[from];
    return flags;
  };
  auto updateFlags = [&](const Op &op, unsigned flags) {
    if (op.code == "compare")
      return op.valueBits == 64 ? wideFlags : narrowFlags;
    if (op.flagsClobbered || op.code == "opaque")
      return unresolvedFlags;
    return flags;
  };
  bool flagsChanged = true;
  while (flagsChanged) {
    flagsChanged = false;
    for (int i = 0; i < n; i++)
      if (p.dom.visited[i]) {
        auto flags = incomingFlags(i);
        for (auto &op : p.blocks[i].ops)
          flags = updateFlags(op, flags);
        if (flagsOut[i] != flags) {
          flagsOut[i] = flags;
          flagsChanged = true;
        }
      }
  }
  for (int i = 0; i < n; i++)
    if (p.dom.visited[i]) {
      auto flags = incomingFlags(i);
      for (auto &op : p.blocks[i].ops) {
        if (op.code == "branch" && op.args[0] == "cmp_l") {
          if (flags == wideFlags || flags == narrowFlags)
            op.valueBits = flags == wideFlags ? 64 : 32;
          else
            p.issue(op.address,
                    "Reaching flags lack a modeled comparison of one width");
        }
        flags = updateFlags(op, flags);
      }
    }
  if (arm)
    p.promoteStack();
  else
    p.promoteAMD64Frame();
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
      [ir addObject:@{
        @"address" : addr(o.address),
        @"block" : addr(x.va),
        @"op" : ns(o.code),
        @"decoded" :
            ns(std::lower_bound(first, end, o.address,
                                [](const Ins &i, U va) { return i.va < va; })
                   ->mnemonic),
        @"writes" : strings(writes(o)),
        @"operands" : strings(o.args),
        @"predicate" : ns(o.relation),
        @"flags" : o.flagsClobbered ? @"unresolved arithmetic flags"
        : o.code == "compare"       ? @"comparison operands"
                                    : @"unchanged or outside model",
        @"valueBits" : o.code == "opaque" ? NSNull.null : @(o.valueBits),
        @"displacement" : @(o.displacement),
        @"memory" : (o.code == "load32" || o.code == "frame.add32")
            ? @"read four bytes from local stack storage"
        : o.code == "load64"  ? @"read eight bytes from local stack storage"
        : o.code == "store32" ? @"write four bytes to local stack storage"
        : o.code == "store64" ? @"write eight bytes to local stack storage"
        : o.code == "opaque"  ? @"unknown"
                              : @"unmodeled ABI return or register-only",
        @"reachable" : @(p.dom.visited.test(i))
      }];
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
    if (std::any_of(p.inputs.begin(), p.inputs.end(),
                    [](const Str &r) { return r.starts_with("stack_"); }))
      p.issue(f.start, "Stack slot may be read before initialization");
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
    @"components" : components,
    @"normalizedDigest" : digest,
    @"status" : p.complete ? @"modeled" : @"partial",
    @"valueBits" : @(p.wide ? 64 : 32),
    @"scope" : p.wide
        ? @"64-bit integer return and register flow on observed direct edges"
        : @"low 32-bit integer return and register flow on observed direct "
          @"edges",
    @"style" : ns(style),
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
      @"Source-level types, floating point, memory beyond promoted aligned four- and eight-byte stack slots, exceptions and indirect destinations remain unresolved."
    ]
  };
}
