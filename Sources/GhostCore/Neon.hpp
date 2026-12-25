#pragma once
#include "IntrinsicText.hpp"
#include "ScalarIR.hpp"

namespace ghost::besteffort {
// Integer views of the ARM SIMD bank. A scalar or short vector write clears
// the high bits, but writing one indexed lane keeps the rest of the register.
struct NeonOperand {
  Str reg;
  unsigned bits = 0, lane = 0, shift = 0;
  bool indexed = false;
};
inline NeonOperand neonOperand(const Str &part) {
  auto dot = part.find('.');
  auto base = part.substr(0, dot);
  auto c = carrier(base, true);
  if (c.kind == Carrier::ignored) return {"#0", registerBits(base, true)};
  if (c.kind != Carrier::value) return {};
  if (dot == Str::npos)
    return {c.name, registerBits(part, true)};
  if (!base.starts_with("v")) return {};
  const Str format = part.substr(dot + 1);
  auto laneBits = [](char c) -> unsigned {
    return c == 'b' ? 8 : c == 'h' ? 16 : c == 's' ? 32 : c == 'd' ? 64 : 0;
  };
  if (format.size() >= 4 && format[1] == '[' && format.back() == ']') {
    unsigned lane = laneBits(format.front());
    auto index = integerText(format.substr(2, format.size() - 3));
    if (!lane || !index || *index < 0 || *index >= 128 / lane) return {};
    return {c.name, lane, lane, unsigned(*index) * lane, true};
  }
  if (format.size() < 2) return {};
  auto count = integerText(format.substr(0, format.size() - 1));
  unsigned lane = laneBits(format.back());
  if (!count || *count < 1 || *count > 16) return {};
  unsigned bits = unsigned(*count) * lane;
  if (bits != 64 && bits != 128) return {};
  return {c.name, bits, lane};
}

// ST1 {vN.T}[0], [xB], xM writes the low lane before advancing xB.
// Reuse the unaligned SIMD store only when lane zero is the low bytes.
inline bool neonLaneStore(const Vec<Str> &parts, scalar::Op &op) {
  if (parts.size() != 3 || !parts[0].starts_with("{v") || !parts[0].ends_with("}[0]") ||
      !parts[1].starts_with("[x") || !parts[1].ends_with("]") || !parts[2].starts_with("x"))
    return false;
  const auto lane = neonOperand(parts[0].substr(1, parts[0].size() - 5) + "[0]");
  const auto base = parts[1].substr(1, parts[1].size() - 2);
  const auto &step = parts[2];
  if (!lane.indexed || lane.shift || carrier(base, true).kind != Carrier::value ||
      carrier(step, true).kind != Carrier::value)
    return false;
  Access store;
  store.store = true;
  store.bytes = lane.bits / 8;
  store.value = lane.reg;
  store.at.base = base;
  op.code = "memory.access";
  op.accesses = {store};
  op.args = store.reads();
  if (step != base) op.args.push_back(step);
  op.exact.push_back({base, "add", {base, step}, 64});
  return true;
}

inline bool neonTransfer(const Str &m, const Vec<Str> &parts, scalar::Op &op) {
  if (parts.size() < 2 || parts.size() > 3) return false;
  const auto dst = neonOperand(parts[0]), src = neonOperand(parts[1]);
  if (!dst.bits || (!dst.reg.starts_with("v") && !src.reg.starts_with("v")) || dst.reg == "#0")
    return false;
  auto finish = [&](Vec<Str> args, Str expression) {
    op.dest = dst.reg;
    op.code = "neon." + m;
    op.args = std::move(args);
    op.vectorExpression = std::move(expression);
    op.observed = false;
    return true;
  };
  auto narrow = [](unsigned bits, const Str &s) {
    return bits == 128 ? s : "(uint" + std::to_string(bits) + "_t)(" + s + ")";
  };
  auto read = [&](unsigned bits) {
    Str x = scalar::cValue(src.reg, 64);
    if (src.shift) x += " >> " + std::to_string(src.shift);
    return narrow(bits, x);
  };
  if (m == "movi" && parts[1].starts_with("#")) {
    auto imm = integerText(parts[1]);
    unsigned bits = dst.lane ? dst.lane : dst.bits;
    if (!imm || bits > 64 || (bits < 64 && U(*imm) > 255)) return false;
    U value = *imm;
    if (parts.size() == 3) {
      bool fill = parts[2].starts_with("msl ");
      if (!fill && !parts[2].starts_with("lsl ")) return false;
      auto shift = integerText(parts[2].substr(4));
      if (!shift || *shift < 0 || *shift >= bits) return false;
      value = (value << *shift) | (fill ? (U{1} << *shift) - 1 : 0);
    }
    for (unsigned n = bits; n < 64; n *= 2) value |= value << n;
    if (!value) {
      op.code = "copy";
      op.dest = dst.reg;
      op.args = {"#0"};
      op.observed = false;
      return true;
    }
    Str text = scalar::cLiteral(value, 64);
    if (dst.bits == 128) text = "((vector_t)" + text + " << 64) | " + text;
    return finish({"#" + std::to_string(value)}, text);
  }
  if (!src.bits) return false;
  if (parts.size() == 2) {
    if (m == "dup" && dst.lane && !dst.indexed && src.bits >= dst.lane) {
      // Multiply one zero-extended lane by a one in every lane.
      Str ones = "(~(vector_t)0 / " + scalar::cLiteral(scalar::truncate(~U{0}, dst.lane), 64) + ")";
      return finish({src.reg}, narrow(dst.bits, read(dst.lane) + " * " + ones));
    }
    if (m != "mov" && m != "umov" && m != "fmov") return false;
    if (dst.indexed && src.bits >= dst.bits) {
      Str by = " << " + std::to_string(dst.shift);
      Str mask = scalar::cLiteral(scalar::truncate(~U{0}, dst.bits), 64);
      return finish({dst.reg, src.reg}, "(" + dst.reg + " & ~((vector_t)" + mask + by +
                    ")) | ((vector_t)" + read(dst.bits) + by + ")");
    }
    if (dst.bits == src.bits || (src.indexed && dst.bits > src.bits))
      return finish({src.reg}, read(src.bits));
    return false;
  }
  const auto other = neonOperand(parts[2]);
  if (dst.lane != 8 || dst.indexed || src.bits != dst.bits || other.bits != dst.bits)
    return false;
  const Str &a = src.reg, &b = other.reg, &d = dst.reg;
  if (m == "bsl" || m == "bit" || m == "bif") {
    const Str &mask = m == "bsl" ? d : b;
    return finish({d, a, b}, narrow(dst.bits, "(" + mask + " & " + (m == "bif" ? d : a) +
                  ") | (~" + mask + " & " + (m == "bsl" ? b : m == "bit" ? d : a) + ")"));
  }
  Str symbol = m == "and" ? " & " : m == "orr" ? " | " : m == "bic" ? " & ~" :
               m == "orn" ? " | ~" : m == "eor" ? " ^ " : "";
  if (symbol.empty()) return false;
  return finish({a, b}, narrow(dst.bits, a + symbol + b));
}
} // namespace ghost::besteffort
