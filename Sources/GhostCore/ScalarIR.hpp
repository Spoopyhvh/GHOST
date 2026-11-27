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
  unsigned valueBits = 32;
};
inline bool stackLoad(const Str &code) {
  return code == "load32" || code == "load64";
}
inline bool stackStore(const Str &code) {
  return code == "store32" || code == "store64";
}
inline bool immediate(const Str &s) { return !s.empty() && s.front() == '#'; }
inline Str register64(const Str &s, bool arm) {
  if (arm && (s == "wzr" || s == "xzr"))
    return "#0";
  if (arm && s.size() > 1 && (s[0] == 'x' || s[0] == 'w')) {
    unsigned number;
    auto [end, error] =
        std::from_chars(s.data() + 1, s.data() + s.size(), number);
    if (error == std::errc{} && end == s.data() + s.size() && number < 31 &&
        s.substr(1) == std::to_string(number))
      return "x" + std::to_string(number);
    return {};
  }
  if (arm)
    return {};
  static const std::map<Str, Str> aliases = {
      {"eax", "rax"}, {"ebx", "rbx"}, {"ecx", "rcx"}, {"edx", "rdx"},
      {"esi", "rsi"}, {"edi", "rdi"}, {"ebp", "rbp"}, {"esp", "rsp"}};
  if (auto match = aliases.find(s); match != aliases.end())
    return match->second;
  for (const auto &[low, full] : aliases)
    if (s == full)
      return full;
  for (unsigned r = 8; r <= 15; r++) {
    auto full = "r" + std::to_string(r);
    if (s == full || s == full + "d")
      return full;
  }
  return {};
}
inline U truncate(U value, unsigned bits) {
  return bits == 32 ? static_cast<uint32_t>(value) : value;
}
inline bool isWideRegister(const Str &name, bool arm) {
  return (arm && name == "xzr") ||
         register64(name, arm) == name && !name.empty();
}
inline unsigned extensionBits(const Str &op) {
  return op.ends_with("b") ? 8 : op.ends_with("h") ? 16 : 32;
}
inline bool extension(const Str &op) {
  return op.starts_with("sxt") || op.starts_with("uxt");
}
inline U signBit(unsigned bits) { return U{1} << (bits - 1); }
inline Str cLiteral(U value, unsigned bits) {
  return std::to_string(value) + (bits == 64 ? "ull" : "u");
}
inline Str operand(Str s, bool arm, bool wide = false) {
  if (wide) {
    auto reg = register64(s, arm);
    if (!reg.empty())
      return reg;
  }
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
  U n;
  auto [end, err] = std::from_chars(s.data(), s.data() + s.size(), n, base);
  if (err != std::errc{} || end != s.data() + s.size() ||
      (!wide && n > UINT32_MAX))
    return {};
  return "#" +
         std::to_string(truncate(negative ? U{0} - n : n, wide ? 64 : 32));
}
inline Op decode(const Ins &i, bool arm, bool wide = false) {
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
  Vec<Str> raw;
  Vec<Str> args;
  for (size_t p = 0; p < i.operands.size();) {
    auto end = i.operands.find(", ", p);
    raw.push_back(i.operands.substr(p, end - p));
    args.push_back(operand(raw.back(), arm, wide));
    if (end == Str::npos)
      break;
    p = end + 2;
  }
  if (wide && !raw.empty() && isWideRegister(raw[0], arm))
    op.valueBits = 64;
  const auto &m = i.mnemonic;
  auto linkRegister = [](const Str &r) {
    return r == "lr" || r == "x30" || r == "w30";
  };
  if (arm && (std::any_of(i.writes.begin(), i.writes.end(), linkRegister) ||
              (!raw.empty() && linkRegister(raw.front())))) {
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
    auto &e = *i.lea;
    auto project = [&](Str r) {
      if (r.empty())
        return Str("#0");
      if (wide)
        return register64(r, false);
      if (low.contains(r))
        r = low.at(r);
      else if (r.size() > 1 && r[0] == 'r' && isdigit(r[1]) && r.back() != 'd')
        r += "d";
      return operand(r, false);
    };
    auto base = project(e.base), index = project(e.index);
    auto dest = operand(e.dest, false, wide);
    if (!base.empty() && !index.empty() && dest != "esp" && dest != "rsp" &&
        !dest.empty() &&
        (e.scale == 1 || e.scale == 2 || e.scale == 4 || e.scale == 8)) {
      op.valueBits = wide && isWideRegister(e.dest, false) ? 64 : 32;
      return set(op.valueBits == 64 ? "address.u64" : "address.low32", dest,
                 {base, index, "#" + std::to_string(e.scale),
                  "#" + std::to_string(truncate(U(e.disp), op.valueBits))});
    }
  }
  if (i.stack) {
    if (i.stack->bytes == 8 && !wide) {
      op.reason = "stack access requires a 64-bit projection";
      return op;
    }
    op.valueBits = i.stack->bytes * 8;
    auto reg = operand(i.stack->reg, arm, wide);
    if (!arm && (reg == "esp" || reg == "ebp" || reg == "rsp" || reg == "rbp"))
      return op;
    op.displacement = i.stack->offset;
    if (!arm && !reg.empty() && m == "add") {
      op.flagsClobbered = true;
      return set("frame.add32", reg, {reg});
    }
    if (!reg.empty() && (i.stack->store || !immediate(reg)))
      return i.stack->store
                 ? set(op.valueBits == 64 ? "store64" : "store32", "", {reg})
                 : set(op.valueBits == 64 ? "load64" : "load32", reg, {});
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
  if (!arm && !args.empty() && (args[0] == "esp" || args[0] == "rsp"))
    return op;
  if (i.flow == "return" && m == "ret" && i.operands.empty()) {
    op.valueBits = wide ? 64 : 32;
    return set("return", "",
               {arm ? (wide ? "x0" : "w0") : (wide ? "rax" : "eax")});
  }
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
  if (!wide && arm && m == "mov" && i.operands.starts_with("x")) {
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
  if (arm && wide && m == "movk" && (args.size() == 2 || args.size() == 3) &&
      !args[0].empty() && !immediate(args[0]) && immediate(args[1])) {
    U lane = std::stoull(args[1].substr(1));
    U shift = 0;
    if (args.size() == 3) {
      if (!raw[2].starts_with("lsl #"))
        return op;
      auto count = operand(raw[2].substr(4), arm, wide);
      if (!immediate(count))
        return op;
      shift = std::stoull(count.substr(1));
    }
    if (lane <= 0xffff && shift % 16 == 0 && shift < op.valueBits)
      return set("insert16", args[0],
                 {args[0], args[1], "#" + std::to_string(shift)});
  }
  if (std::any_of(args.begin(), args.end(),
                  [](const Str &a) { return a.empty(); }))
    return op;
  if (arm && args.size() == 2 && !immediate(args[0]) &&
      (m == "sxtb" || m == "sxth" || m == "uxtb" || m == "uxth" ||
       (wide && (m == "sxtw" || m == "uxtw"))))
    return set(m, args[0], {args[1]});
  if (!arm && wide && m == "movsxd" && args.size() == 2 && op.valueBits == 64 &&
      !immediate(args[0]) && !immediate(args[1]))
    return set("sxtw", args[0], {args[1]});
  if (wide && !args.empty() && !immediate(args[0])) {
    static const std::map<Str, Str> shifts = {
        {"lsl", "shl"}, {"lsr", "shr"}, {"asr", "ashr"}, {"shl", "shl"},
        {"sal", "shl"}, {"shr", "shr"}, {"sar", "ashr"}};
    auto shift = shifts.find(m);
    if (shift != shifts.end() && args.size() == (arm ? 3u : 2u) &&
        immediate(args.back())) {
      U count = std::stoull(args.back().substr(1));
      if (!arm || count < op.valueBits) {
        const U effectiveCount = count % op.valueBits;
        op.flagsClobbered = !arm && effectiveCount != 0;
        return set(shift->second, args[0],
                   {arm ? args[1] : args[0],
                    "#" + std::to_string(effectiveCount)});
      }
    }
  }
  if (!arm && args.size() == 2 && !immediate(args[0])) {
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
  if ((m == "mov" || (!arm && wide && m == "movabs")) && args.size() == 2 &&
      !immediate(args[0]))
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
      {"uge", ">="}, {"shl", "<<"},        {"shr", ">>"}};
  return symbols.at(op);
}
inline Str cValue(const Str &arg, unsigned bits = 32) {
  return immediate(arg)
             ? cLiteral(truncate(std::stoull(arg.substr(1)), bits), bits)
             : arg;
}
inline Str condition(const Op &op, bool wide) {
  Str lhs = cValue(op.args[0], op.valueBits),
      rhs = cValue(op.args[1], op.valueBits);
  if (wide && op.valueBits == 32) {
    lhs = "(uint32_t)" + lhs;
    rhs = "(uint32_t)" + rhs;
  }
  if (op.relation.starts_with("s")) {
    const auto bit =
        op.valueBits == 64 ? "0x8000000000000000ull" : "0x80000000u";
    lhs = "(" + lhs + " ^ " + bit + ")";
    rhs = "(" + rhs + " ^ " + bit + ")";
  }
  return lhs + " " + binary(op.relation) + " " + rhs;
}
} // namespace ghost::scalar
