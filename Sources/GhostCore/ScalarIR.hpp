#pragma once
#include "Model.hpp"
#include <charconv>
#include <optional>
namespace ghost::scalar {
struct Op {
  U address;
  Str code = "opaque", dest;
  Vec<Str> args;
  bool flagsClobbered = false;
  int displacement = 0;
  Str relation, reason = "instruction outside the integer model";
};
inline bool immediate(const Str &s) { return !s.empty() && s.front() == '#'; }
inline Str operand(Str s, bool arm) {
  if (arm && s == "wzr")
    return "#0";
  if (arm && s.size() > 1 && s[0] == 'w') {
    unsigned n;
    auto [p, e] = std::from_chars(s.data() + 1, s.data() + s.size(), n);
    if (e == std::errc{} && p == s.data() + s.size() && n < 31 &&
        s == "w" + std::to_string(n))
      return s;
  }
  static const std::set<Str> x86 = {
      "eax", "ebx", "ecx",  "edx",  "esi",  "edi",  "ebp",  "esp",
      "r8d", "r9d", "r10d", "r11d", "r12d", "r13d", "r14d", "r15d"};
  if (!arm && x86.contains(s))
    return s;
  if (s.starts_with("#"))
    s.erase(0, 1);
  bool negative = s.starts_with("-");
  if (negative)
    s.erase(0, 1);
  int base = s.starts_with("0x") ? 16 : 10;
  if (base == 16)
    s.erase(0, 2);
  uint32_t n;
  auto [end, err] = std::from_chars(s.data(), s.data() + s.size(), n, base);
  if (err != std::errc{} || end != s.data() + s.size())
    return {};
  return "#" + std::to_string(negative ? 0u - n : n);
}
inline Op decode(const Ins &i, bool arm) {
  Op op{i.va};
  if (i.needsRelocation) {
    op.reason = "pending object-file relocation";
    return op;
  }
  auto set = [&](Str code, Str dest, Vec<Str> args) {
    op.code = code;
    op.dest = dest;
    op.args = args;
    op.reason.clear();
    return op;
  };
  Vec<Str> args;
  for (size_t p = 0; p < i.operands.size();) {
    auto end = i.operands.find(", ", p);
    args.push_back(operand(i.operands.substr(p, end - p), arm));
    if (end == Str::npos)
      break;
    p = end + 2;
  }
  const auto &m = i.mnemonic;
  if (arm && std::any_of(i.writes.begin(), i.writes.end(), [](const Str &r) {
        return r == "lr" || r == "x30" || r == "w30";
      })) {
    op.reason = "link register may change the return destination";
    return op;
  }
  if (!arm && m == "push" && i.operands == "rbp")
    return set("frame.save", "", {});
  if (!arm && m == "mov" && i.operands == "rbp, rsp")
    return set("frame.establish", "", {});
  if (!arm && m == "pop" && i.operands == "rbp")
    return set("frame.restore", "", {});
  if (i.lea) {
    static const std::map<Str, Str> low = {
        {"rax", "eax"}, {"rbx", "ebx"}, {"rcx", "ecx"}, {"rdx", "edx"},
        {"rdi", "edi"}, {"rsi", "esi"}, {"rsp", "esp"}, {"rbp", "ebp"}};
    auto project = [&](Str r) {
      if (r.empty())
        return Str("#0");
      if (low.contains(r))
        r = low.at(r);
      else if (r.size() > 1 && r[0] == 'r' && isdigit(r[1]) && r.back() != 'd')
        r += "d";
      return operand(r, false);
    };
    auto &e = *i.lea;
    auto base = project(e.base), index = project(e.index);
    if (!base.empty() && !index.empty() && e.dest != "esp" &&
        !operand(e.dest, false).empty() &&
        (e.scale == 1 || e.scale == 2 || e.scale == 4 || e.scale == 8))
      return set("address.low32", e.dest,
                 {base, index, "#" + std::to_string(e.scale),
                  "#" + std::to_string(uint32_t(e.disp))});
  }
  if (i.stack) {
    auto reg = operand(i.stack->reg, arm);
    if (!arm && (reg == "esp" || reg == "ebp"))
      return op;
    op.displacement = i.stack->offset;
    if (!arm && !reg.empty() && m == "add") {
      op.flagsClobbered = true;
      return set("frame.add32", reg, {reg});
    }
    if (!reg.empty() && (i.stack->store || !immediate(reg)))
      return i.stack->store ? set("store32", "", {reg})
                            : set("load32", reg, {});
  }
  if (arm && (m == "add" || m == "sub") &&
      i.operands.starts_with("sp, sp, #") && args.size() == 3 &&
      immediate(args[2])) {
    auto n = std::stoul(args[2].substr(1));
    if (n <= 65536 && n % 16 == 0) {
      op.displacement = m == "sub" ? -static_cast<int>(n) : static_cast<int>(n);
      return set("stack.adjust", "", {});
    }
  }
  if (!arm && !args.empty() && args[0] == "esp" && m == "mov")
    return op;
  if (i.flow == "return" && m == "ret" && i.operands.empty())
    return set("return", "", {arm ? "w0" : "eax"});
  if (i.flow == "jump" && i.direct)
    return set("jump", "", {});
  if (i.flow == "conditional" && i.direct) {
    if (arm && (m == "cbz" || m == "cbnz") && args.size() == 2 &&
        !args[0].empty()) {
      op.relation = m == "cbz" ? "eq" : "ne";
      return set("branch", "", {args[0], "#0"});
    }
    static const std::map<Str, Str> conditions = {
        {"b.eq", "eq"},  {"je", "eq"},    {"b.ne", "ne"},  {"jne", "ne"},
        {"b.lt", "slt"}, {"jl", "slt"},   {"b.ge", "sge"}, {"jge", "sge"},
        {"b.gt", "sgt"}, {"jg", "sgt"},   {"b.le", "sle"}, {"jle", "sle"},
        {"b.lo", "ult"}, {"b.cc", "ult"}, {"jb", "ult"},   {"b.hs", "uge"},
        {"b.cs", "uge"}, {"jae", "uge"},  {"b.ls", "ule"}, {"jbe", "ule"},
        {"b.hi", "ugt"}, {"ja", "ugt"}};
    auto c = conditions.find(m);
    if (c != conditions.end()) {
      op.relation = c->second;
      return set("branch", "", {"cmp_l", "cmp_r"});
    }
  }
  if (arm && m == "mov" && i.operands.starts_with("x")) {
    auto split = i.operands.find(", x");
    if (split != Str::npos) {
      auto dst = operand("w" + i.operands.substr(1, split - 1), true);
      auto src = operand("w" + i.operands.substr(split + 3), true);
      if (!dst.empty() && !immediate(dst) && !src.empty())
        return set("copy", dst, {src});
    }
  }
  if (m == "nop")
    return set("nop", "", {});
  if (std::any_of(args.begin(), args.end(),
                  [](const Str &a) { return a.empty(); }))
    return op;
  if (arm && args.size() == 2 && !immediate(args[0]) &&
      (m == "sxtb" || m == "sxth" || m == "uxtb" || m == "uxth"))
    return set(m, args[0], {args[1]});
  if (!arm && args.size() == 2 && !immediate(args[0]) && args[0] != "esp") {
    static const std::map<Str, Str> ops = {{"add", "add"},  {"sub", "sub"},
                                           {"imul", "mul"}, {"xor", "xor"},
                                           {"or", "or"},    {"and", "and"}};
    if (ops.contains(m)) {
      op.flagsClobbered = true;
      if (m == "xor" && args[0] == args[1])
        return set("copy", args[0], {"#0"});
      return set(ops.at(m), args[0], args);
    }
  }
  if (!arm && args.size() == 1 && !immediate(args[0]) && args[0] != "esp" &&
      (m == "inc" || m == "dec")) {
    op.flagsClobbered = true;
    return set(m == "inc" ? "add" : "sub", args[0], {args[0], "#1"});
  }
  if (!arm && m == "test" && args.size() == 2 && args[0] == args[1])
    return set("compare", "", {args[0], "#0"});
  if (m == "cmp" && args.size() == 2)
    return set("compare", "", args);
  if (m == "mov" && args.size() == 2 && !immediate(args[0]))
    return set("copy", args[0], {args[1]});
  static const std::map<Str, Str> arithmetic = {{"add", "add"}, {"sub", "sub"},
                                                {"mul", "mul"}, {"eor", "xor"},
                                                {"orr", "or"},  {"and", "and"}};
  auto a = arithmetic.find(m);
  if (arm && a != arithmetic.end() && args.size() == 3 && !immediate(args[0]))
    return set(a->second, args[0], {args[1], args[2]});
  return op;
}
inline Vec<Str> writes(const Op &op) {
  if (op.code == "compare")
    return {"cmp_l", "cmp_r"};
  if (!op.dest.empty())
    return {op.dest};
  return {};
}
inline Str binary(const Str &op) {
  static const std::map<Str, Str> symbols = {
      {"add", "+"},  {"frame.add32", "+"}, {"sub", "-"},  {"mul", "*"},
      {"xor", "^"},  {"or", "|"},          {"and", "&"},  {"eq", "=="},
      {"ne", "!="},  {"slt", "<"},         {"sle", "<="}, {"sgt", ">"},
      {"sge", ">="}, {"ult", "<"},         {"ule", "<="}, {"ugt", ">"},
      {"uge", ">="}};
  return symbols.at(op);
}
inline Str cValue(const Str &arg) {
  return immediate(arg) ? arg.substr(1) + "u" : arg;
}
inline Str condition(const Op &op) {
  Str lhs = cValue(op.args[0]), rhs = cValue(op.args[1]);
  if (op.relation.starts_with("s")) {
    lhs = "(" + lhs + " ^ 0x80000000u)";
    rhs = "(" + rhs + " ^ 0x80000000u)";
  }
  return lhs + " " + binary(op.relation) + " " + rhs;
}
} // namespace ghost::scalar
