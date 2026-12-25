#pragma once
#include "ScalarIR.hpp"

namespace ghost::besteffort::xmm {
// Legacy SSE only. Operands are raw bits and vector_t is unsigned __int128.
// A memory source uses an explicit load, so aliasing, stack tracking and
// confidence follow exactly the same path as a stand-alone vector load.
inline Vec<scalar::Op> steps(const Ins &i, bool big) {
  using scalar::Op;
  if (i.needsRelocation || big) return {};
  const auto &m = i.mnemonic;
  static const std::set<Str> binary = {
      "andps", "andpd", "pand", "andnps", "andnpd", "pandn", "orps", "orpd", "por",
      "xorps", "xorpd", "pxor", "paddq", "paddd", "psubq", "psubd", "pcmpeqd", "pcmpeqq",
      "pminud", "pmaxud", "psubusw", "packusdw", "punpckldq", "unpcklps", "unpckhpd"};
  const bool shift = m == "psllq" || m == "psrlq";
  const bool control = m == "pshufd" || m == "palignr" || m == "pextrq";
  const bool transfer = m == "movd" || m == "movq";
  const bool scalarMove = m == "movss" || m == "movsd";
  if (!binary.contains(m) && !shift && !control && !transfer && !scalarMove && m != "pmovzxwd")
    return {};
  auto parts = splitOperands(i.operands);
  if (parts.size() != (control ? 3 : 2)) return {};
  const auto &dst = parts[0], &src = parts[1];
  // Keep the existing register XOR and zero-idiom handling.
  if ((m == "pxor" || m == "xorps" || m == "xorpd") && src.find('[') == Str::npos) return {};
  auto isXmm = [](const Str &r) { return r.starts_with("xmm") && registerBits(r, false) == 128; };
  Op op{i.va};
  op.reason.clear();
  op.valueBits = 64;
  op.code = "xmm." + m;
  op.dest = carrier(dst, false).name;
  if (transfer) {
    const unsigned bits = m == "movq" ? 64 : 32;
    if (!(isXmm(dst) && (registerBits(src, false) == bits || (bits == 64 && isXmm(src)))) &&
        !(isXmm(src) && registerBits(dst, false) == bits)) return {};
    op.args = {carrier(src, false).name};
    return {op};
  }
  if (m == "pextrq") {
    if (!isXmm(src) || registerBits(dst, false) != 64) return {};
  } else if (!isXmm(dst)) return {};
  if (shift || control) {
    const auto imm = integerText(parts.back());
    if (!imm || *imm < 0 || *imm > 255) return {};
    op.args = {"#" + std::to_string(*imm)};
    if (shift) {
      op.args.insert(op.args.begin(), dst);
      return {op};
    }
  }
  Vec<Op> result;
  Str operand = src;
  if (!isXmm(src)) {
    if (scalarMove || i.size < 2) return {};
    const bool narrow = m == "pmovzxwd";
    Ins move = i;
    move.mnemonic = narrow ? "mov" : "movdqu";
    move.operands = (narrow ? "rax, " : "xmm0, ") + src;
    auto accesses = memoryAccesses(move, false, big);
    if (!accesses || accesses->size() != 1 || !accesses->front().typed || accesses->front().store)
      return {};
    operand = "xmm_mem";
    accesses->front().value = operand;
    Op load{i.va};
    load.code = "memory.access";
    load.valueBits = 64;
    load.observed = true;
    load.reason.clear();
    load.args = accesses->front().reads();
    load.accesses = *accesses;
    result.push_back(std::move(load));
  }
  op.args.insert(op.args.begin(), operand);
  if (m != "pshufd" && m != "pextrq" && m != "pmovzxwd")
    op.args.insert(op.args.begin(), dst);
  result.push_back(std::move(op));
  return result;
}

// Cast each lane back to its own width before packing. No inter-lane
// carries, signed shifts, or shifts by the width of an operand.
inline Str text(const scalar::Effect &effect) {
  const auto m = effect.code.substr(4);
  const auto &a = effect.args[0];
  if (m == "movd" || m == "movq")
    return (m == "movd" ? "(uint32_t)" : "(uint64_t)") + a;
  const auto &b = effect.args.size() > 1 ? effect.args[1] : a;
  if (m == "movsd" || m == "movss") {
    const Str type = m == "movsd" ? "uint64_t" : "uint32_t";
    return "(" + a + " & ~(vector_t)(" + type + ")-1) | (" + type + ")" + b;
  }
  if (m == "pand" || m == "andpd" || m == "andps") return a + " & " + b;
  if (m == "pandn" || m == "andnpd" || m == "andnps") return "~" + a + " & " + b;
  if (m == "por" || m == "orpd" || m == "orps") return a + " | " + b;
  if (m == "pxor" || m == "xorpd" || m == "xorps") return a + " ^ " + b;
  auto control = [&] { return std::stoul(effect.args.back().substr(1)); };
  if (m == "pextrq") return "(uint64_t)(" + a + " >> " + (control() & 1 ? "64" : "0") + ")";
  if (m == "palignr") {
    const auto bits = control() * 8;
    if (bits == 0) return b;
    if (bits >= 256) return "0";
    if (bits >= 128) return a + " >> " + std::to_string(bits - 128);
    return "(" + b + " >> " + std::to_string(bits) + ") | (" + a + " << " + std::to_string(128 - bits) + ")";
  }
  auto lane = [](const Str &r, unsigned n, unsigned width) {
    return "(uint" + std::to_string(width) + "_t)(" + r +
           (n ? " >> " + std::to_string(n * width) : "") + ")";
  };
  const bool shift = m == "psllq" || m == "psrlq";
  if (shift && control() >= 64) return "0";
  const unsigned width = m == "packusdw" || m == "psubusw" ? 16 :
      shift || m == "paddq" || m == "psubq" || m == "pcmpeqq" || m == "unpckhpd" ? 64 : 32;
  Str out;
  for (unsigned n = 0; n < 128 / width; ++n) {
    const Str x = lane(a, n, width), y = lane(b, n, width);
    Str v;
    if (m == "pshufd") v = lane(a, (control() >> (2 * n)) & 3, 32);
    else if (m == "pmovzxwd") v = lane(a, n, 16);
    else if (m == "punpckldq" || m == "unpcklps") v = lane(n % 2 ? b : a, n / 2, 32);
    else if (m == "unpckhpd") v = lane(n ? b : a, 1, 64);
    else if (shift) v = x + (m == "psllq" ? " << " : " >> ") + std::to_string(control());
    else if (m.starts_with("pcmpeq")) v = x + " == " + y + " ? -1 : 0";
    else if (m == "pmaxud" || m == "pminud") v = x + (m == "pmaxud" ? " > " : " < ") + y + " ? " + x + " : " + y;
    else if (m == "psubusw") v = x + " < " + y + " ? 0 : " + x + " - " + y;
    else if (m == "packusdw") {
      const auto d = lane(n < 4 ? a : b, n % 4, 32);
      v = d + " >= 2147483648u ? 0 : " + d + " > 65535 ? 65535 : " + d;
    } else v = x + (m.starts_with("padd") ? " + " : " - ") + y;
    out += (n ? " | " : "") + Str("((vector_t)(uint") + std::to_string(width) + "_t)(" + v + ") << " +
           std::to_string(n * width) + ")";
  }
  return out;
}
} // namespace ghost::besteffort::xmm
