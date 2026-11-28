#pragma once
#include "ScalarIR.hpp"

// Fixed-width unsigned expressions for scalar assignments. Input leaves refer
// to an effect operand by index, keeping the SSA use distinct from its C name.
namespace ghost::scalar {
enum class IntegerKind { input, literal, cast, add, sub, mul, bitAnd, bitOr, bitXor, shl, shr };
struct IntegerExpression {
  IntegerKind kind;
  unsigned bits;
  U value = 0;
  Vec<IntegerExpression> children;

  static IntegerExpression input(unsigned bits, unsigned index) {
    return {IntegerKind::input, bits, index};
  }
  static IntegerExpression literal(unsigned bits, U value) {
    return {IntegerKind::literal, bits, truncate(value, bits)};
  }
  IntegerExpression cast(unsigned target) const {
    return {IntegerKind::cast, target, 0, {*this}};
  }
  IntegerExpression binary(IntegerKind op, IntegerExpression rhs) const {
    require(bits == rhs.bits, "inconsistent expression operand widths");
    if (op == IntegerKind::shl || op == IntegerKind::shr)
      require(rhs.kind == IntegerKind::literal && rhs.value < bits, "invalid bit-vector shift");
    return {op, bits, 0, {*this, std::move(rhs)}};
  }
  Str render(const Effect &effect) const {
    if (kind == IntegerKind::literal) return cLiteral(value, bits);
    if (kind == IntegerKind::input) return widthCast(cValue(effect.args.at(value), bits), bits);
    const auto lhs = children.at(0).render(effect);
    if (kind == IntegerKind::cast) return widthCast(lhs, bits);
    static const std::map<IntegerKind, Str> symbols = {
      {IntegerKind::add, "+"}, {IntegerKind::sub, "-"}, {IntegerKind::mul, "*"},
      {IntegerKind::bitAnd, "&"}, {IntegerKind::bitOr, "|"}, {IntegerKind::bitXor, "^"},
      {IntegerKind::shl, "<<"}, {IntegerKind::shr, ">>"}};
    return "(" + lhs + " " + symbols.at(kind) + " " + children.at(1).render(effect) + ")";
  }
};

inline std::optional<IntegerExpression> integerExpression(const Effect &e) {
  using E = IntegerExpression;
  using K = IntegerKind;
  const auto bits = e.bits;
  static const std::map<Str, K> basic = {
    {"add", K::add}, {"sub", K::sub}, {"mul", K::mul}, {"xor", K::bitXor},
    {"and", K::bitAnd}, {"or", K::bitOr}};
  if (bits != 32 && bits != 64) return {};
  auto arg = [&](unsigned i) { return E::input(bits, i); };
  auto imm = [&](unsigned i) {
    const auto &s = e.args.at(i);
    require(immediate(s), "expected integer expression immediate");
    return std::stoull(s.substr(1));
  };
  if (auto found = basic.find(e.code); found != basic.end() && e.args.size() == 2)
    return arg(0).binary(found->second, arg(1));
  if (e.code.ends_with(".lsl") || e.code.ends_with(".lsr")) {
    auto shifted = arg(1).binary(e.code.ends_with(".lsl") ? K::shl : K::shr, E::literal(bits, imm(2)));
    return arg(0).binary(basic.at(e.code.substr(0, e.code.size()-4)), shifted);
  }
  if (e.code.ends_with(".sxtw") || e.code.ends_with(".uxtw")) {
    auto offset = E::input(32, 1).cast(64);
    if (e.code.ends_with(".sxtw")) {
      auto sign = E::literal(64, signBit(32));
      offset = offset.binary(K::bitXor, sign).binary(K::sub, sign);
    }
    return arg(0).binary(e.code.starts_with("add.") ? K::add : K::sub,
                         offset.binary(K::shl, E::literal(bits, imm(2))));
  }
  if (e.code == "extract.unsigned") {
    const auto width = imm(2);
    require(width > 0 && width <= bits && imm(1) <= bits - width, "invalid bitfield");
    return arg(0).binary(K::shr, E::literal(bits, imm(1)))
                 .binary(K::bitAnd, E::literal(bits, truncate(~U{0}, width)));
  }
  if (e.code == "umaddl" || e.code == "umsubl") {
    auto product = E::input(32, 0).cast(64).binary(K::mul, E::input(32, 1).cast(64));
    return arg(2).binary(e.code == "umaddl" ? K::add : K::sub, product);
  }
  return {};
}
}
