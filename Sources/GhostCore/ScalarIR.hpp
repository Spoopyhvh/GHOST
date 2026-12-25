#pragma once
#include "MemoryAccess.hpp"
#include <charconv>
#include <memory>
#include <optional>
namespace ghost::scalar {
// After an x86 multiplication only carry and overflow are defined, and they are
// equal. cmp_l holds them as 0 or 1. Best-effort pass only.
// INC and DEC keep the carry flag, so no condition may take it from them.
enum class Flags { unchanged, subtract, add, armLogic, x86Logic, multiply, increment, decrement };
inline Str flagKind(Flags flags) {
  switch (flags) {
  case Flags::subtract: return "subtract";
  case Flags::add: return "add";
  case Flags::armLogic: return "arm-logical";
  case Flags::x86Logic: return "x86-logical";
  case Flags::multiply: return "x86-multiply";
  case Flags::increment: return "x86-increment";
  case Flags::decrement: return "x86-decrement";
  case Flags::unchanged: return "unchanged";
  }
  return "unchanged";
}
struct Exact;
struct FlagValues;
struct Effect {
  Str dest, code;
  Vec<Str> args;
  unsigned bits;
  std::shared_ptr<const Exact> tree = {}; // best-effort pass only
};
struct Op {
  U address;
  Str code = "opaque", dest;
  Vec<Str> args;
  bool flagsClobbered = false;
  int displacement = 0;
  Str relation, reason = "instruction outside the integer model";
  unsigned valueBits = 32;
  Flags flagOutput = Flags::unchanged, flagInput = Flags::unchanged;
  unsigned predicateBits = 0, flagBits = 0;
  bool preserveUpper = false;
  int stackOperand = -1;
  std::optional<int> frameOffset;
  Vec<Str> storedBytes;
  bool armCondition = false;
  // Best-effort pass only. The modeled pass leaves these at their defaults.
  bool observed = false;     // always live and always printed
  bool definesFlags = false; // also produces the raw architectural flags
  Vec<Str> unknownWrites;    // each receives a new unknown SSA value
  Vec<Str> keptWrites;       // a call keeps these if it follows the convention
  Vec<Str> lowWrites;        // a call keeps only the low part of these
  Vec<Str> targetReads;      // registers that hold an indirect call target
  Vec<Effect> exact;         // modeled part of an operation, reads the old state
  Str import;                // exact import name that a call reaches
  bool noReturn = false;     // that import never returns
  bool stackProbe = false; // keeps every register that a caller can use
  bool exactFirst = false;   // print that part before the statement
  Vec<besteffort::Access> accesses; // memory with a described address
  enum class Memory { none, reads, writes, unknown } memory = Memory::none; // otherwise
  bool authenticates = false; // signs or checks a pointer, never uses it
  bool signsLink = false;     // signs the return address in x30 with SP
  Str linkKey;                // key of a PACIxSP or AUTIxSP without a second modifier
  Str statement;             // text for an operation outside the model
  Str predicateText;         // condition that the integer model cannot express
  bool exactPredicate = false; // that text is exact: it tests bits of `flags`
  bool conditional = false;  // the last two operands are the comparison
  bool ownFlags = false;     // `exact` sets cmp_l and cmp_r
  unsigned flagsNeeded = 0;  // bits of `flags` that must be known here
  std::shared_ptr<FlagValues> flagValues; // each flag, when flagOutput cannot say
  std::optional<Effect> packedFlags;      // exact `flags`, when a line reads them
  Str vectorExpression; // exact full-width SIMD assignment, with dependencies in args
};
// Values the engine cannot compute. Constant folding must never evaluate them.
inline bool unknownValue(const Str &code) {
  // The scalar constant lattice cannot represent full SIMD results.
  return code == "input" || code == "memory.load" || code.starts_with("unknown.") ||
         code.starts_with("neon.") || code.starts_with("xmm.");
}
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
  return bits < 64 ? value & ((U{1} << bits) - 1) : value;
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
inline Str relationFor(Str condition, bool arm) {
  if (arm) {
    if (condition.starts_with("b."))
      condition.erase(0, 2);
    static const std::map<Str, Str> relations = {
        {"eq", "eq"}, {"ne", "ne"}, {"lt", "slt"}, {"ge", "sge"},
        {"gt", "sgt"}, {"le", "sle"}, {"lo", "ult"}, {"cc", "ult"},
        {"hs", "uge"}, {"cs", "uge"}, {"ls", "ule"}, {"hi", "ugt"}};
    if (auto entry = relations.find(condition); entry != relations.end())
      return entry->second;
  } else {
    static const std::map<Str, Str> relations = {
        {"e", "eq"}, {"ne", "ne"}, {"l", "slt"}, {"ge", "sge"},
        {"g", "sgt"}, {"le", "sle"}, {"b", "ult"}, {"ae", "uge"},
        {"be", "ule"}, {"a", "ugt"}};
    if (auto entry = relations.find(condition); entry != relations.end())
      return entry->second;
  }
  return {};
}
inline Str lowByteParent(const Str &name, bool wide) {
  static const std::map<Str, Str> parents = {
      {"al", "eax"}, {"bl", "ebx"}, {"cl", "ecx"}, {"dl", "edx"},
      {"sil", "esi"}, {"dil", "edi"}, {"r8b", "r8d"}, {"r9b", "r9d"},
      {"r10b", "r10d"}, {"r11b", "r11d"}, {"r12b", "r12d"},
      {"r13b", "r13d"}, {"r14b", "r14d"}, {"r15b", "r15d"}};
  auto p = parents.find(name);
  if (p == parents.end())
    return {};
  return wide ? register64(p->second, false) : p->second;
}
inline const std::map<Str, Str> x86Binary = {
    {"add", "add"}, {"sub", "sub"}, {"imul", "mul"}, {"xor", "xor"},
    {"or", "or"}, {"and", "and"}};
inline Flags x86Flags(const Str &op) {
  if (op == "sub") return Flags::subtract;
  if (op == "add") return Flags::add;
  if (op == "and" || op == "or" || op == "xor") return Flags::x86Logic;
  return Flags::unchanged;
}
// `stackPointer` also decodes arithmetic on SP and RSP as ordinary 64-bit
// arithmetic. Only the best-effort pass asks for it.
inline Op decode(const Ins &i, bool arm, bool wide = false, bool stackPointer = false) {
  const bool armStack = stackPointer && arm && wide, x86Stack = stackPointer && !arm && wide;
  Op op{i.va};
  op.armCondition = arm;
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
    args.push_back(armStack && raw.back() == "sp" ? "sp" : operand(raw.back(), arm, wide));
    if (end == Str::npos)
      break;
    p = end + 2;
  }
  if (wide && !raw.empty() && (isWideRegister(raw[0], arm) || (armStack && raw[0] == "sp")))
    op.valueBits = 64;
  // The only shift that an immediate operand of ADD or SUB can have.
  if (armStack && raw.size() == 4 && raw[3] == "lsl #12" && immediate(args[2]) &&
      (i.mnemonic == "add" || i.mnemonic == "sub" || i.mnemonic == "adds" || i.mnemonic == "subs")) {
    args[2] = "#" + std::to_string(std::stoull(args[2].substr(1)) << 12);
    args.pop_back();
    raw.pop_back();
  }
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
    if (!base.empty() && !index.empty() && dest != "esp" && (dest != "rsp" || (x86Stack && e.dest == "rsp")) &&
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
    if (reg.empty())
      return op;
    if (i.stack->store)
      return set(op.valueBits == 64 ? "store64" : "store32", "", {reg});
    // A local slot replaces this marker once the frame has been validated.
    if (!arm && m == "cmp") {
      op.stackOperand = i.stack->memoryFirst ? 0 : 1;
      return set("compare", "", i.stack->memoryFirst ? Vec<Str>{"", reg}
                                                      : Vec<Str>{reg, ""});
    }
    if (!arm && x86Binary.contains(m) && !immediate(reg)) {
      op.stackOperand = 1;
      op.flagOutput = x86Flags(m);
      op.flagsClobbered = true;
      return set(m == "add" && op.valueBits == 32 ? "frame.add32"
                                                       : x86Binary.at(m),
                 reg, {reg, ""});
    }
    if (!immediate(reg))
      return set(op.valueBits == 64 ? "load64" : "load32", reg, {});
    return op;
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
  if (!arm && !args.empty() && (args[0] == "esp" || args[0] == "rsp") &&
      !(x86Stack && raw[0] == "rsp"))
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
    if (arm && (m == "tbz" || m == "tbnz") && args.size() == 3 &&
        !args[0].empty() && immediate(args[1]) &&
        std::stoull(args[1].substr(1)) < op.valueBits) {
      op.relation = m == "tbz" ? "bit-eq" : "bit-ne";
      return set("branch", "", {args[0], args[1]});
    }
    op.relation = relationFor(arm ? m : m.substr(1), arm);
    if (!op.relation.empty())
      return set("branch", "", {"cmp_l", "cmp_r"});
  }
  if (arm && m == "csel" && args.size() == 4 && !args[0].empty() &&
      !immediate(args[0]) && !args[1].empty() && !args[2].empty()) {
    op.relation = relationFor(raw[3], true);
    if (!op.relation.empty())
      return set("select", args[0], {args[1], args[2], "cmp_l", "cmp_r"});
  }
  if (!arm && m.starts_with("cmov") && args.size() == 2 &&
      !args[0].empty() && !args[1].empty() && !immediate(args[0]) &&
      !immediate(args[1])) {
    op.relation = relationFor(m.substr(4), false);
    if (!op.relation.empty())
      return set("select", args[0], {args[1], args[0], "cmp_l", "cmp_r"});
  }
  // A 64-bit "mov xA, xB" copies the whole register. Lifting it as a 32-bit
  // copy in the low-word projection let a proof treat a full-register move
  // as zero-extending (9.1 audit CA-01). It now stays opaque in the narrow
  // decode, which makes the function use the 64-bit projection instead.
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
  if (!arm && !raw.empty()) {
    // MOVZX to a 32-bit destination clears its upper half. For AH/CH/DH/BH
    // the source is bits 8..15, even when both operands name the same parent.
    if (m == "movzx" && raw.size() == 2 && !args[0].empty() && !immediate(args[0]) &&
        args[0] != "rsp" && args[0] != "esp" && args[0] != "rbp" && args[0] != "ebp") {
      Str source = lowByteParent(raw[1], wide);
      unsigned offset = 0, size = 8;
      if (source.empty()) {
        static const std::map<Str, Str> highBytes = {
            {"ah", "eax"}, {"ch", "ecx"}, {"dh", "edx"}, {"bh", "ebx"}};
        static const std::map<Str, Str> words = {
            {"ax", "eax"}, {"cx", "ecx"}, {"dx", "edx"}, {"bx", "ebx"},
            {"si", "esi"}, {"di", "edi"}, {"r8w", "r8d"}, {"r9w", "r9d"},
            {"r10w", "r10d"}, {"r11w", "r11d"}, {"r12w", "r12d"}, {"r13w", "r13d"},
            {"r14w", "r14d"}, {"r15w", "r15d"}};
        if (auto high = highBytes.find(raw[1]); high != highBytes.end()) {
          source = operand(high->second, false, wide);
          offset = 8;
        } else if (auto word = words.find(raw[1]); word != words.end()) {
          source = operand(word->second, false, wide);
          size = 16;
        }
      }
      if (!source.empty())
        return set("extract.unsigned", args[0],
                   {source, "#" + std::to_string(offset), "#" + std::to_string(size)});
    }
    const auto dest = lowByteParent(raw[0], wide);
    if (!dest.empty() && raw.size() == 1 && m.starts_with("set")) {
      op.relation = relationFor(m.substr(3), false);
      if (!op.relation.empty()) {
        op.valueBits = wide ? 64 : 32;
        op.preserveUpper = true;
        return set("setcc8", dest, {dest, "cmp_l", "cmp_r"});
      }
    }
    if (!dest.empty() && raw.size() == 2 && m == "or") {
      auto src = lowByteParent(raw[1], wide);
      if (src.empty() && immediate(args[1]) &&
          std::stoull(args[1].substr(1)) <= 0xff)
        src = args[1];
      if (!src.empty()) {
        op.valueBits = wide ? 64 : 32;
        op.flagBits = 8;
        op.flagOutput = Flags::x86Logic;
        op.preserveUpper = true;
        return set("or8", dest, {dest, src});
      }
    }
  }
  // In the extended-register encoding, extend Wm before the optional
  // left shift. SP addressing is deliberately handled by the stack model.
  if (arm && wide && (m == "add" || m == "sub") && raw.size() == 4 &&
      !args[0].empty() && !immediate(args[0]) && !args[1].empty() && !args[2].empty() &&
      (raw[0][0] == 'x' || args[0] == "sp") && (raw[1][0] == 'x' || args[1] == "sp") &&
      raw[2][0] == 'w') {
    const auto space = raw[3].find(' ');
    const Str ext = raw[3].substr(0, space);
    if (ext == "sxtw" || ext == "uxtw") {
      const Str count = space == Str::npos ? "#0" : operand(raw[3].substr(space + 1), true, wide);
      if (immediate(count) && std::stoull(count.substr(1)) <= 4)
        return set(m + "." + ext, args[0], {args[1], args[2], count});
    }
  }
  // A64 shifted-register instructions apply the immediate shift to Rm
  // before the arithmetic/logical operation. Leave flag-setting variants,
  // rotates, extensions, and stack-pointer forms outside this model.
  if (arm && raw.size() == 4 && !args[0].empty() && !immediate(args[0])) {
    static const std::map<Str, Str> baseOps = {
        {"add", "add"}, {"sub", "sub"}, {"and", "and"},
        {"orr", "or"}, {"eor", "xor"}};
    const auto base = baseOps.find(m);
    const bool left = raw[3].starts_with("lsl #");
    const bool right = raw[3].starts_with("lsr #");
    auto width = [](const Str &r) { return r == "sp" ? 'x' : r[0]; };
    const bool sameWidth = width(raw[0]) == width(raw[1]) && width(raw[1]) == width(raw[2]);
    if (base != baseOps.end() && (left || right) && sameWidth &&
        !args[1].empty() && !args[2].empty() &&
        (args[1] == "sp" || !register64(raw[1], true).empty()) && !register64(raw[2], true).empty()) {
      auto shift = operand(raw[3].substr(4), true, wide);
      if (immediate(shift) && std::stoull(shift.substr(1)) < op.valueBits)
        return set(base->second + (left ? ".lsl" : ".lsr"), args[0],
                   {args[1], args[2], shift});
    }
  }
  if (std::any_of(args.begin(), args.end(),
                  [](const Str &a) { return a.empty(); }))
    return op;
  if (arm && m == "ubfx" && args.size() == 4 && !immediate(args[0]) &&
      !register64(raw[1], true).empty() && raw[0][0] == raw[1][0] &&
      immediate(args[2]) && immediate(args[3])) {
    const auto start = std::stoull(args[2].substr(1));
    const auto width = std::stoull(args[3].substr(1));
    if (start < op.valueBits && width != 0 && width <= op.valueBits - start)
      return set("extract.unsigned", args[0], {args[1], args[2], args[3]});
  }
  if (arm && wide && (m == "umaddl" || m == "umsubl") && args.size() == 4 &&
      !immediate(args[0]) && raw[0][0] == 'x' &&
      raw[1][0] == 'w' && raw[2][0] == 'w' && raw[3][0] == 'x')
    return set(m, args[0], {args[1], args[2], args[3]});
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
  if (!arm && args.size() == 2 && !immediate(args[0]) && x86Binary.contains(m)) {
    op.flagsClobbered = true;
    op.flagOutput = x86Flags(m);
    if (m == "xor" && args[0] == args[1])
      return set("copy", args[0], {"#0"});
    return set(x86Binary.at(m), args[0], args);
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
  if (args.size() == 2 && ((arm && m == "tst") || (!arm && m == "test"))) {
    op.flagOutput = arm ? Flags::armLogic : Flags::x86Logic;
    return set("and", "", args);
  }
  if (arm && args.size() == 2 && m == "cmn") {
    op.flagOutput = Flags::add;
    return set("add", "", args);
  }
  if (arm && args.size() == 3 && !immediate(args[0])) {
    if (m == "adds" || m == "subs") {
      op.flagOutput = m == "adds" ? Flags::add : Flags::subtract;
      return set(m == "adds" ? "add" : "sub", args[0], {args[1], args[2]});
    }
    if (m == "ands") {
      op.flagOutput = Flags::armLogic;
      return set("and", args[0], {args[1], args[2]});
    }
  }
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
inline bool logical(Flags flags) {
  return flags == Flags::armLogic || flags == Flags::x86Logic;
}
inline bool consumesFlags(const Op &op) {
  if (op.exactPredicate)
    return false;
  return op.code == "select" || op.code == "setcc8" || op.conditional ||
         ((op.code == "branch" || op.code == "branch.open") &&
          op.args.front() == "cmp_l");
}
inline Vec<Effect> effects(const Op &op) {
  Vec<Effect> result;
  for (const auto &reg : op.unknownWrites)
    result.push_back({reg, "unknown.write", {}, 64});
  for (const auto &reg : op.keptWrites)
    result.push_back({reg, "call.keep", {reg}, 64});
  for (const auto &reg : op.lowWrites)
    result.push_back({reg, "unknown.low", {reg}, 64});
  for (const auto &access : op.accesses)
    if (access.typed && !access.store && !access.value.empty())
      result.push_back({access.value, "memory.load", access.reads(), 64});
  // Flags come first, so that printed text reads the old operands.
  if (op.definesFlags)
    result.push_back(op.packedFlags ? *op.packedFlags : Effect{"flags", "unknown.flags", op.args, 64});
  result.insert(result.end(), op.exact.begin(), op.exact.end());
  auto append = [&](Str dest, Str code, Vec<Str> args, unsigned bits = 0) {
    result.push_back({dest, code, args, bits ? bits : op.valueBits});
  };
  if (op.code == "compare" || (op.flagOutput != Flags::unchanged && op.flagOutput != Flags::multiply && !op.ownFlags)) {
    if (logical(op.flagOutput)) {
      const bool byteOr = op.code == "or8";
      append("cmp_l", byteOr ? "or.low8" : op.code, op.args, op.flagBits);
      append("cmp_r", "copy", {"#0"}, op.flagBits);
    } else {
      append("cmp_l", "copy", {op.args[0]});
      append("cmp_r", "copy", {op.args[1]});
    }
  }
  if (!op.dest.empty())
    append(op.dest, op.code == "or8" && !op.preserveUpper ? "or.low8" : op.code, op.args);
  for (unsigned i = 0; i < op.storedBytes.size(); i++)
    append(op.storedBytes[i], "extract.byte",
           {op.args[0], "#" + std::to_string(i * 8)});
  return result;
}
inline Vec<Str> writes(const Op &op) {
  Vec<Str> out = op.unknownWrites;
  out.insert(out.end(), op.keptWrites.begin(), op.keptWrites.end());
  out.insert(out.end(), op.lowWrites.begin(), op.lowWrites.end());
  for (const auto &access : op.accesses)
    if (access.typed && !access.store && !access.value.empty())
      out.push_back(access.value);
  for (const auto &effect : op.exact)
    out.push_back(effect.dest);
  if (op.definesFlags)
    out.push_back("flags");
  if (op.code == "compare" || (op.flagOutput != Flags::unchanged && op.flagOutput != Flags::multiply && !op.ownFlags))
    out.insert(out.end(), {"cmp_l", "cmp_r"});
  if (!op.dest.empty())
    out.push_back(op.dest);
  out.insert(out.end(), op.storedBytes.begin(), op.storedBytes.end());
  return out;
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
inline Str widthCast(const Str &value, unsigned bits) {
  return "(uint" + std::to_string(bits) + "_t)(" + value + ")";
}
inline Str condition(const Op &op) {
  if (!op.predicateText.empty())
    return op.predicateText;
  const unsigned bits = op.predicateBits ? op.predicateBits : op.valueBits;
  const size_t start = op.conditional ? op.args.size() - 2 : op.code == "select" ? 2 : op.code == "setcc8" ? 1 : 0;
  const auto l = widthCast(cValue(op.args[start], bits), bits);
  const auto r = widthCast(cValue(op.args[start + 1], bits), bits);
  if (op.relation == "bit-eq" || op.relation == "bit-ne")
    return "((" + l + " >> " + r + ") & 1u) " +
           (op.relation == "bit-eq" ? "==" : "!=") + " 0u";
  if (op.flagInput == Flags::multiply)
    return op.args[start] + (op.relation == "ult" || op.relation == "overflow" ? " != 0" : " == 0");
  const auto sign = cLiteral(signBit(bits), bits);
  const auto signedIf = [&](const Str &value) { return "(" + value + " ^ " + sign + ")"; };
  if (op.relation == "mi" || op.relation == "pl") {
    const Str value = logical(op.flagInput) ? l
        : widthCast(l + (op.flagInput == Flags::add || op.flagInput == Flags::increment ? " + " : " - ") + r, bits);
    return "(" + value + " & " + sign + ") " + (op.relation == "mi" ? "!=" : "==") + " 0u";
  }
  if (op.flagInput == Flags::unchanged || op.flagInput == Flags::subtract || op.flagInput == Flags::decrement) {
    const bool signedRelation = op.relation.starts_with("s");
    return (signedRelation ? signedIf(l) : l) + " " + binary(op.relation) +
           " " + (signedRelation ? signedIf(r) : r);
  }
  bool addition = op.flagInput == Flags::add || op.flagInput == Flags::increment;
  Str res = addition ? widthCast(l + " + " + r, bits) : l;
  Str zero = "(" + res + " == 0u)";
  Str negative = "((" + res + " & " + sign + ") != 0u)";
  Str carry = addition ? "(" + res + " < " + l + ")" : "0";
  Str overflow = addition ? "((~(" + l + " ^ " + r + ") & (" + res +
                                " ^ " + l + ") & " + sign + ") != 0u)"
                          : "0";
  // The canonical unsigned relations use borrow. For ARM addition and
  // logical flag producers, the architecture's C flag is the inverse.
  Str borrow = op.flagInput == Flags::armLogic ||
                       (addition && op.armCondition)
                   ? "!(" + carry + ")"
                   : carry;
  Str less = "(" + negative + " != " + overflow + ")";
  if (op.relation == "eq") return zero;
  if (op.relation == "ne") return "!" + zero;
  const auto family = op.relation.front() == 's' ? less : "(" + borrow + ")";
  if (op.relation.ends_with("lt")) return family;
  if (op.relation.ends_with("ge")) return "!" + family;
  if (op.relation.ends_with("le")) return "(" + family + " || " + zero + ")";
  return "(!" + family + " && !" + zero + ")";
}
} // namespace ghost::scalar
