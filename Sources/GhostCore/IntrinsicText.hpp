#pragma once
#include "RegisterEffects.hpp"
#include <charconv>
#include <optional>
namespace ghost::besteffort {
// Name and arguments of an operation outside the integer model. Arguments
// follow the operand order of the instruction. A memory operand becomes
// base, index (if any), byte offset. Text that is neither a register nor a
// number is quoted, so nothing is dropped. Registers that the instruction
// reads without naming them come last.
struct IntrinsicText {
  Str name;
  Vec<Str> args;
};
inline std::optional<int64_t> integerText(Str s) {
  if (s.starts_with("#")) s.erase(0, 1);
  const bool negative = s.starts_with("-");
  if (negative) s.erase(0, 1);
  const int base = s.starts_with("0x") ? 16 : 10;
  if (base == 16) s.erase(0, 2);
  U n = 0;
  auto [end, error] = std::from_chars(s.data(), s.data() + s.size(), n, base);
  if (s.empty() || error != std::errc{} || end != s.data() + s.size()) return {};
  return static_cast<int64_t>(negative ? U{0} - n : n);
}
inline Str numberText(int64_t n) {
  if (n >= -65536 && n <= 65536) return std::to_string(n);
  char text[20];
  const U magnitude = n < 0 && n >= -(int64_t{1} << 32) ? U{0} - U(n) : U(n);
  std::snprintf(text, sizeof text, "0x%llx", static_cast<unsigned long long>(magnitude));
  return (magnitude == U(n) ? "" : "-") + Str(text);
}
inline Vec<Str> splitOperands(const Str &text) {
  Vec<Str> out;
  Str item;
  int depth = 0;
  for (size_t p = 0; p < text.size(); p++) {
    const char c = text[p];
    depth += (c == '[' || c == '{') - (c == ']' || c == '}');
    if (c == ',' && !depth) {
      out.push_back(item);
      item.clear();
      while (p + 1 < text.size() && text[p + 1] == ' ') p++;
    } else
      item += c;
  }
  if (!item.empty()) out.push_back(item);
  return out;
}
// Width of a named register, 0 when the name does not say.
inline unsigned registerBits(const Str &r, bool arm) {
  if (carrier(r, arm).kind == Carrier::unknown) return 0;
  if (arm) {
    if (r == "sp" || r == "fp" || r == "lr") return 64;
    switch (r[0]) {
    case 'x': case 'd': return 64;
    case 'w': case 's': return 32;
    case 'h': return 16;
    case 'b': return 8;
    case 'q': return 128;
    default: return 0;
    }
  }
  if (r.find("mm") != Str::npos) return r[0] == 'x' ? 128 : r[0] == 'y' ? 256 : 512;
  if (r[0] == 'e' || (isdigit(r[1]) && r.back() == 'd')) return 32;
  if (r.back() == 'l' || r.back() == 'h' || (isdigit(r[1]) && r.back() == 'b')) return 8;
  if (r[0] != 'r' || (isdigit(r[1]) && r.back() == 'w')) return 16;
  return 64;
}
// The exact part of an instruction that moves its base register: PUSH, POP,
// LEAVE and A64 pre- or post-index writeback. The memory access itself uses
// the value from before the instruction.
struct BaseUpdate {
  Str dest, source;
  int64_t delta;
  bool first = false; // print before the access, which overwrites the source
  std::optional<IntrinsicText> access; // clearer than the original mnemonic
};
inline std::optional<BaseUpdate> baseUpdate(const Ins &i, bool arm) {
  if (i.needsRelocation) return {};
  const auto operands = splitOperands(i.operands);
  if (arm) {
    const bool pair = i.mnemonic == "ldp" || i.mnemonic == "stp" || i.mnemonic == "ldpsw";
    if (!pair && !i.mnemonic.starts_with("ldr") && !i.mnemonic.starts_with("str")) return {};
    const size_t at = pair ? 2 : 1;
    if (operands.size() <= at || operands[at][0] != '[') return {};
    const auto &memory = operands[at];
    const auto close = memory.find(']');
    if (close == Str::npos) return {};
    const auto parts = splitOperands(memory.substr(1, close - 1));
    std::optional<int64_t> delta;
    if (memory.ends_with("!") && parts.size() == 2 && operands.size() == at + 1)
      delta = integerText(parts[1]);
    else if (close + 1 == memory.size() && parts.size() == 1 && operands.size() == at + 2)
      delta = integerText(operands[at + 1]);
    if (!delta || parts.empty()) return {};
    const auto base = carrier(parts[0], true);
    if (base.kind != Carrier::value || (parts[0] != "sp" && registerBits(parts[0], true) != 64)) return {};
    // Writeback to a transferred register is unpredictable.
    for (size_t k = 0; k < at; k++)
      if (const auto c = carrier(operands[k], true);
          c.kind == Carrier::unknown || (c.kind == Carrier::value && c.name == base.name))
        return {};
    return BaseUpdate{base.name, base.name, *delta, false, {}};
  }
  if (i.mnemonic == "leave" && i.operands.empty() && !i.bytes.starts_with("66"))
    return BaseUpdate{"rsp", "rbp", 8, true, IntrinsicText{"__load64", {"rbp", "0"}}};
  const bool push = i.mnemonic == "push";
  if ((!push && i.mnemonic != "pop") || operands.size() != 1) return {};
  const auto &operand = operands[0];
  if (operand.find('[') != Str::npos) {
    // POP computes an RSP-based address after the increment.
    if (!operand.starts_with("qword ptr") || (!push && operand.find("rsp") != Str::npos)) return {};
    return BaseUpdate{"rsp", "rsp", push ? -8 : 8, false, {}};
  }
  Str value;
  if (const auto c = carrier(operand, false); c.kind == Carrier::value && registerBits(operand, false) == 64)
    value = c.name;
  else if (const auto n = integerText(operand); push && n && !i.bytes.starts_with("66"))
    value = numberText(*n);
  else
    return {};
  if (push) return BaseUpdate{"rsp", "rsp", -8, false, IntrinsicText{"__store64", {"rsp", "-8", value}}};
  if (value == "rsp") return {}; // the loaded value replaces the increment
  return BaseUpdate{"rsp", "rsp", 8, false, IntrinsicText{"__load64", {"rsp", "0"}}};
}
inline IntrinsicText intrinsicText(const Ins &i, const Vec<Str> &reads, bool arm,
                                   bool separateUpdate = false) {
  static const Str pending = "__unrelocated";
  IntrinsicText out;
  std::set<Str> shown;
  const auto &m = i.mnemonic;
  const auto operands = splitOperands(i.operands);
  auto quote = [](const Str &s) { return "\"" + s + "\""; };
  auto number = [&](const Str &s) -> std::optional<Str> {
    const auto n = integerText(s);
    if (!n) return {};
    return i.needsRelocation ? pending : numberText(*n);
  };
  auto reg = [&](const Str &s) -> std::optional<Str> {
    const auto c = carrier(s, arm);
    if (c.kind == Carrier::unknown) return {};
    if (c.kind == Carrier::ignored) return Str("0");
    shown.insert(c.name);
    return !arm && s.size() == 2 && s[1] == 'h' ? c.name + " >> 8" : c.name;
  };
  auto scalar = [&](const Str &s) {
    if (auto r = reg(s)) return *r;
    if (auto n = number(s)) return *n;
    return quote(s);
  };
  unsigned memoryBits = 0;
  bool memory = false;
  auto address = [&](const Str &text) {
    const auto open = text.find('['), close = text.rfind(']');
    const Str prefix = text.substr(0, open), body = text.substr(open + 1, close - open - 1);
    memory = true;
    if (arm) {
      const auto parts = splitOperands(body);
      out.args.push_back(parts.empty() ? quote(text) : scalar(parts[0]));
      if (parts.size() < 2) out.args.push_back(i.needsRelocation ? pending : "0");
      for (size_t p = 1; p < parts.size(); p++) out.args.push_back(scalar(parts[p]));
      if (text.ends_with("!") && !separateUpdate) out.args.push_back(quote("pre-index"));
      return;
    }
    static const std::map<Str, unsigned> sizes = {{"byte", 8}, {"word", 16}, {"dword", 32},
        {"qword", 64}, {"xword", 80}, {"tbyte", 80}, {"xmmword", 128}, {"ymmword", 256}, {"zmmword", 512}};
    if (auto s = sizes.find(prefix.substr(0, prefix.find(' '))); s != sizes.end())
      memoryBits = s->second;
    if (const auto colon = prefix.find(':'); colon != Str::npos)
      out.args.push_back(quote(prefix.substr(prefix.find_last_of(' ', colon) + 1,
                                             colon - prefix.find_last_of(' ', colon) - 1)));
    Str base, index;
    int64_t offset = 0;
    bool negative = false, relative = false;
    for (size_t p = 0; p < body.size();) {
      const auto end = std::min(body.find(' ', p), body.size());
      const Str term = body.substr(p, end - p);
      p = end + 1;
      if (term == "+" || term == "-") {
        negative = term == "-";
      } else if (const auto star = term.find('*'); star != Str::npos) {
        index = scalar(term.substr(0, star)) + " * " + term.substr(star + 1);
      } else if (term == "rip" || term == "eip") {
        relative = true;
      } else if (const auto n = integerText(term)) {
        offset += negative ? -*n : *n;
      } else
        (base.empty() ? base : index) = scalar(term);
    }
    if (relative) {
      base = i.needsRelocation ? pending : numberText(static_cast<int64_t>(i.va + i.size + U(offset)));
      offset = 0;
    }
    out.args.push_back(base.empty() ? "0" : base);
    if (!index.empty()) out.args.push_back(index);
    out.args.push_back(i.needsRelocation && !relative ? pending : numberText(offset));
  };
  auto starts = [&](std::initializer_list<const char *> list) {
    return std::any_of(list.begin(), list.end(), [&](const char *p) { return m.starts_with(p); });
  };
  auto is = [&](std::initializer_list<const char *> list) {
    return std::any_of(list.begin(), list.end(), [&](const char *p) { return m == p; });
  };
  const bool memoryFirst = !operands.empty() && operands[0].find('[') != Str::npos;
  // Leading operands that are only written.
  size_t results = 0;
  if (i.flow == "call")
    results = 0; // The operand is the target.
  else if (arm)
    results = is({"ldp", "ldpsw"}) ? 2
              : m.starts_with("st") || (m.starts_with("pac") && m != "pacga") ||
                    starts({"aut", "xpac", "bti"}) || is({"cmp", "cmn", "tst", "ccmp", "ccmn", "fcmp",
                                           "fccmp", "bfi", "bfxil", "movk", "nop"}) ? 0 : 1;
  else if (!memoryFirst)
    results = starts({"mov", "cvt", "sqrt", "cmov", "set"}) || is({"bsf", "bsr", "lea", "pop"}) ||
              (m == "imul" && operands.size() == 3);
  for (size_t p = results; p < operands.size(); p++) {
    const auto &text = operands[p];
    if (text.find('[') != Str::npos && text.find(']') != Str::npos && (!arm || text[0] == '[')) {
      address(text);
      if (arm && !text.ends_with("!") && p + 1 < operands.size()) {
        ++p;
        if (!separateUpdate) {
          out.args.back() = scalar(operands[p]);
          out.args.push_back(quote("post-index"));
        }
      }
    } else
      out.args.push_back(scalar(text));
  }
  for (const auto &r : reads)
    if (!shown.contains(r)) out.args.push_back(r);

  // The return address comes first, then SP, then the second modifier.
  if (arm && (m.starts_with("autiasppc") || m.starts_with("autibsppc"))) {
    out.args = reads;
    if (!m.ends_with("r") || i.operands == "xzr") out.args.push_back(scalar(i.operands));
    out.name = "__" + m;
    return out;
  }
  // The suffix states the access or operation width.
  Str name = "__" + m;
  auto bits = [&](size_t p) { return p < operands.size() ? registerBits(operands[p], arm) : 0; };
  if (arm) {
    auto shape = [&](size_t p) -> Str {
      if (p >= operands.size()) return "";
      const auto &s = operands[p];
      if (const auto dot = s.find('.'); s[0] == 'v' && dot != Str::npos) return s.substr(dot + 1);
      return bits(p) ? Str(1, s == "sp" || s == "fp" || s == "lr" ? 'x' : s[0]) : "";
    };
    if (is({"ldrsb", "ldrsh", "ldursb", "ldursh"}))
      name += "_to" + std::to_string(bits(0));
    else if (memory) {
      if (is({"ldr", "ldur", "str", "stur", "ldp", "stp"}))
        name += std::to_string(bits(0));
    } else if (m[0] == 'f' || is({"scvtf", "ucvtf"})) {
      const auto to = shape(0), from = shape(1);
      if (!to.empty()) name += "_" + to;
      if (!from.empty() && from != to) name += "_" + from;
    } else if (bits(0))
      name += std::to_string(bits(0));
  } else {
    // Say whether the memory operand is read, written, or both.
    if (memory && m != "lea" && m != "nop")
      name += !memoryFirst || is({"cmp", "test", "bt", "push", "mul", "div", "idiv", "imul"}) ? "_load"
              : starts({"mov", "set"}) || m == "pop" ? "_store" : "_update";
    const unsigned width = memoryBits && m != "lea" ? memoryBits : bits(is({"cvtsi2sd", "cvtsi2ss"}) ? 1 : 0);
    if (is({"movzx", "movsx", "movsxd"}))
      name += std::to_string(memoryBits ? memoryBits : bits(1)) + "to" + std::to_string(bits(0));
    else if (width && !(m == "movq" || m == "movd") && (memory || width <= 64))
      name += (isdigit(name.back()) ? "_" : "") + std::to_string(width);
  }
  for (char &c : name)
    if (!std::isalnum(static_cast<unsigned char>(c))) c = '_';
  out.name = name;
  return out;
}
} // namespace ghost::besteffort
