#pragma once
#include "IntrinsicText.hpp"
namespace ghost::besteffort {
// An ordinary load or store, little-endian and without ordering guarantees.
// Atomic, exclusive, acquire/release, segment-relative, 32-bit addressed and
// read-modify-write accesses are never described here.
struct Address {
  Str base, index;    // 64-bit registers, empty when absent
  U scale = 1;
  Str extend;         // "uxtw" or "sxtw": only the low 32 bits of the index
  int64_t offset = 0; // the whole address when there are no registers
};
struct Access {
  bool store = false;
  bool typed = true;       // false: the address is known, the value is not modeled
  unsigned bytes = 0;
  bool sign = false;       // sign-extend a load
  unsigned resultBits = 64; // width that a load extends to before it is zero-extended
  bool merges = false;     // an 8- or 16-bit x86 load keeps the other bits
  bool highByte = false;   // stores bits 8 to 15
  Str value;               // register, "#n", or "" for a discarded load
  Address at;
  Vec<Str> addressReads() const {
    Vec<Str> out;
    if (!at.base.empty()) out.push_back(at.base);
    if (!at.index.empty() && at.index != at.base) out.push_back(at.index);
    return out;
  }
  Vec<Str> reads() const {
    auto out = addressReads();
    if ((store || merges) && !value.empty() && value[0] != '#' &&
        std::find(out.begin(), out.end(), value) == out.end())
      out.push_back(value);
    return out;
  }
  Str addressText() const {
    char number[24];
    if (at.base.empty() && at.index.empty()) {
      std::snprintf(number, sizeof number, "0x%llxull", static_cast<unsigned long long>(at.offset));
      return number;
    }
    Str text = at.base;
    if (!at.index.empty()) {
      const Str index = at.extend == "uxtw" ? "(uint64_t)(uint32_t)(" + at.index + ")"
          : at.extend == "sxtw" ? "(uint64_t)(int64_t)(int32_t)(" + at.index + ")" : at.index;
      text += (text.empty() ? "" : " + ") + index + (at.scale == 1 ? "" : " * " + std::to_string(at.scale));
    }
    if (at.offset)
      text += (at.offset < 0 ? " - " : " + ") + std::to_string(at.offset < 0 ? U{0} - U(at.offset) : U(at.offset));
    return text;
  }
  // SIMD memory transfers can be unaligned. A narrow load also clears
  // every bit above the copied little-endian bytes in the destination.
  Str text(const Str &member = {}) const {
    if (bytes == 16 || value.starts_with("xmm") || value.starts_with("v")) {
      const Str ptr = "(void *)(" + addressText() + ")";
      const Str clear = !store && bytes < 16 ? value + " = 0; " : "";
      return clear + "memcpy(" + (store ? ptr + ", &" + value : "&" + value + ", " + ptr) +
             ", " + std::to_string(bytes) + ");";
    }
    const Str bits = std::to_string(8 * bytes);
    const Str type = Str(sign ? "" : "u") + "int" + bits + "_t";
    const Str place = member.empty() ? "*(" + type + " *)(" + addressText() + ")"
        : sign ? "(" + type + ")" + member : member;
    if (store) {
      if (value[0] == '#') {
        const U n = std::stoull(value.substr(1)), mask = bytes == 8 ? ~U{0} : (U{1} << (8 * bytes)) - 1;
        return place + " = " + std::to_string(n & mask) + (bytes == 8 ? "ull;" : "u;");
      }
      const Str source = highByte ? value + " >> 8" : value;
      return place + " = " + (bytes == 8 ? source : "(uint" + bits + "_t)(" + source + ")") + ";";
    }
    if (value.empty()) return "(void)" + place + ";";
    if (merges)
      return value + " = (" + value + " & ~" + (bytes == 1 ? "0xffull" : "0xffffull") + ") | " + place + ";";
    return value + " = " + (sign && resultBits == 32 ? "(uint32_t)" : sign ? "(int64_t)" : "") + place + ";";
  }
};
inline bool fullXmmMove(const Str &m) {
  return m == "movups" || m == "movaps" || m == "movupd" || m == "movapd" ||
         m == "movdqa" || m == "movdqu";
}
// The accesses of one instruction in the order in which to print them. All
// addresses use register values from before the instruction.
inline std::optional<Vec<Access>> memoryAccesses(const Ins &i, bool arm, bool bigEndianData) {
  if (i.needsRelocation || bigEndianData) return {};
  const auto operands = splitOperands(i.operands);
  const auto &m = i.mnemonic;
  auto wide = [&](const Str &r) -> Str {
    const auto c = carrier(r, arm);
    return c.kind == Carrier::value && registerBits(r, arm) == 64 && c.name != "flags" ? c.name : Str{};
  };
  if (arm) {
    static const std::map<Str, std::pair<unsigned, bool>> sized = {
        {"ldrb", {1, false}}, {"ldurb", {1, false}}, {"ldrh", {2, false}}, {"ldurh", {2, false}},
        {"ldrsb", {1, true}}, {"ldursb", {1, true}}, {"ldrsh", {2, true}}, {"ldursh", {2, true}},
        {"ldrsw", {4, true}}, {"ldursw", {4, true}}, {"ldpsw", {4, true}},
        {"strb", {1, false}}, {"sturb", {1, false}}, {"strh", {2, false}}, {"sturh", {2, false}},
        {"ldr", {0, false}}, {"ldur", {0, false}}, {"str", {0, false}}, {"stur", {0, false}},
        {"ldp", {0, false}}, {"stp", {0, false}}};
    const auto kind = sized.find(m);
    if (kind == sized.end()) return {};
    const bool pair = m == "ldp" || m == "stp" || m == "ldpsw", store = m.starts_with("st");
    const size_t at = pair ? 2 : 1;
    if (operands.size() <= at) return {};
    Access access;
    access.store = store;
    access.sign = kind->second.second;
    if (operands[at][0] == '[') {
      const auto close = operands[at].find(']');
      if (close == Str::npos) return {};
      const auto parts = splitOperands(operands[at].substr(1, close - 1));
      if (parts.empty() || (access.at.base = wide(parts[0])).empty()) return {};
      const bool post = operands.size() == at + 2;
      if (operands.size() > at + 2 || (post && (parts.size() != 1 || close + 1 != operands[at].size()))) return {};
      // Without this the writeback would be lost.
      if ((post || operands[at].ends_with("!")) && !baseUpdate(i, true)) return {};
      if (parts.size() >= 2) {
        if (const auto n = integerText(parts[1])) {
          if (parts.size() != 2) return {};
          access.at.offset = *n;
        } else {
          const auto index = carrier(parts[1], true);
          Str how = parts.size() > 2 ? parts[2] : "";
          unsigned shift = 0;
          if (const auto hash = how.find('#'); hash != Str::npos) {
            const auto n = integerText(how.substr(hash));
            if (!n || *n < 0 || *n > 4) return {};
            shift = *n;
            how = how.substr(0, hash);
            while (how.ends_with(" ")) how.pop_back();
          }
          if (parts.size() > 3 || index.kind != Carrier::value || index.name == "sp") return {};
          const unsigned bits = registerBits(parts[1], true);
          if (how == "uxtw" || how == "sxtw") {
            if (bits != 32) return {};
            access.at.extend = how;
          } else if (bits != 64 || !(how.empty() || how == "lsl" || how == "sxtx" || how == "uxtx"))
            return {};
          access.at.index = index.name;
          access.at.scale = U{1} << shift;
        }
      }
    } else if (const auto target = integerText(operands[at]); target && !pair && !store && operands.size() == 2)
      access.at.offset = *target; // literal pool
    else
      return {};
    Vec<Access> out;
    for (size_t k = 0; k < at; k++) {
      const auto &r = operands[k];
      const auto c = carrier(r, true);
      const unsigned bits = registerBits(r, true);
      const bool zero = c.kind == Carrier::ignored;
      if (c.kind == Carrier::unknown || c.name == "sp" || (!zero && !bits)) return {};
      Access part = access;
      // Scalar SIMD loads zero-extend into vN. Stores keep just the low bits.
      part.typed = zero || c.name[0] == 'x' || (c.name[0] == 'v' && !kind->second.first);
      const unsigned width = zero ? (r[0] == 'x' ? 64 : 32) : bits;
      part.bytes = kind->second.first ? kind->second.first : width / 8;
      if (kind->second.first && !part.typed) return {};
      part.resultBits = width;
      part.value = zero ? (store ? "#0" : "") : c.name;
      part.at.offset = int64_t(U(access.at.offset) + k * part.bytes);
      out.push_back(part);
    }
    if (pair && !store) {
      if (!out[0].value.empty() && out[0].value == out[1].value) return {};
      // The second address must not see the first result.
      if (out[0].value == access.at.base) std::swap(out[0], out[1]);
    }
    return out;
  }
  auto memory = [&](const Str &text, Access &access) {
    static const std::map<Str, unsigned> sizes = {{"byte ptr ", 1}, {"word ptr ", 2}, {"dword ptr ", 4},
        {"qword ptr ", 8}, {"xmmword ptr ", 16}, {"ymmword ptr ", 32}};
    const auto open = text.find('[');
    if (open == Str::npos || !text.ends_with("]")) return false;
    const auto size = sizes.find(text.substr(0, open)); // a segment prefix is not in the table
    if (size == sizes.end()) return false;
    access.bytes = size->second;
    const Str body = text.substr(open + 1, text.size() - open - 2);
    bool negative = false, relative = false;
    U offset = 0;
    for (size_t p = 0; p < body.size();) {
      const auto end = std::min(body.find(' ', p), body.size());
      const Str term = body.substr(p, end - p);
      p = end + 1;
      if (term == "+" || term == "-") {
        negative = term == "-";
      } else if (const auto star = term.find('*'); star != Str::npos) {
        const auto scale = integerText(term.substr(star + 1));
        if (!access.at.index.empty() || !scale || (*scale != 1 && *scale != 2 && *scale != 4 && *scale != 8) ||
            (access.at.index = wide(term.substr(0, star))).empty())
          return false;
        access.at.scale = *scale;
      } else if (term == "rip") {
        relative = true;
      } else if (const auto n = integerText(term)) {
        offset += negative ? U{0} - U(*n) : U(*n);
      } else {
        const Str r = wide(term);
        if (r.empty() || negative) return false;
        if (access.at.base.empty()) access.at.base = r;
        else if (access.at.index.empty()) access.at.index = r;
        else return false;
      }
    }
    if (relative) {
      if (!access.at.base.empty() || !access.at.index.empty()) return false;
      offset += i.va + i.size;
    }
    access.at.offset = int64_t(offset);
    return true;
  };
  Access access;
  if (const auto update = baseUpdate(i, false)) {
    // PUSH, POP and LEAVE of a whole register or an immediate.
    if (!update->access) return {};
    const auto &args = update->access->args;
    access.bytes = 8;
    access.at.base = args[0];
    access.at.offset = *integerText(args[1]);
    access.store = m == "push";
    if (access.store) {
      const auto n = integerText(operands[0]);
      access.value = n ? "#" + std::to_string(U(*n)) : carrier(operands[0], false).name;
    } else
      access.value = m == "leave" ? "rbp" : carrier(operands[0], false).name;
    return Vec<Access>{access};
  }
  if (operands.size() != 2) return {};
  const bool toMemory = operands[0].find('[') != Str::npos;
  static const std::set<Str> vector = {"movaps", "movapd", "movups", "movupd", "movdqa", "movdqu",
                                       "movss", "movsd", "movq", "movd"};
  const bool extends = m == "movzx" || m == "movsx" || m == "movsxd";
  if (m != "mov" && m != "movabs" && !extends && !vector.contains(m)) return {};
  if (!memory(operands[toMemory], access)) {
    access = {};
    if (!memory(operands[!toMemory], access)) return {};
  }
  const Str &other = operands[toMemory];
  access.store = toMemory;
  const auto c = carrier(other, false);
  const unsigned bits = registerBits(other, false);
  const bool high = other.size() == 2 && other[1] == 'h';
  if (const auto n = integerText(other)) {
    if (!toMemory || m != "mov") return {};
    access.value = "#" + std::to_string(U(*n));
    return Vec<Access>{access};
  }
  if (c.kind != Carrier::value) return {};
  access.value = c.name;
  if (c.name.starts_with("xmm")) {
    access.typed = bits == 128 && ((access.bytes == 16 && fullXmmMove(m)) ||
                                    (access.bytes == 4 && (m == "movd" || m == "movss")) ||
                                    (access.bytes == 8 && (m == "movq" || m == "movsd")));
    if (access.typed) access.resultBits = 128;
    return Vec<Access>{access};
  }
  if (vector.contains(m)) return {};
  if (extends) {
    access.sign = m != "movzx";
    if (bits != 32 && bits != 64) return {};
    access.resultBits = bits;
  } else if (bits != 8 * access.bytes)
    return {};
  else if (!toMemory && bits < 32) {
    if (high) return {};
    access.merges = true;
  }
  access.highByte = high;
  return Vec<Access>{access};
}
// A fixed address inside the image: ADR, ADRP or RIP-relative LEA.
inline std::optional<U> memoryAddress(const Ins &i, bool arm) {
  const auto operands = splitOperands(i.operands);
  if (operands.size() != 2 || i.needsRelocation) return {};
  if (arm) {
    const auto n = integerText(operands[1]);
    return n && (i.mnemonic == "adr" || i.mnemonic == "adrp") ? std::optional(U(*n)) : std::nullopt;
  }
  const auto &text = operands[1];
  if (i.mnemonic != "lea" || !text.starts_with("[rip ") || !text.ends_with("]") || text.size() < 8) return {};
  const auto n = integerText(text.substr(7, text.size() - 8));
  if (!n || (text[5] != '+' && text[5] != '-')) return {};
  return i.va + i.size + (text[5] == '-' ? U{0} - U(*n) : U(*n));
}
} // namespace ghost::besteffort
