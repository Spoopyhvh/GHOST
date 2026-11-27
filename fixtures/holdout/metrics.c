#include <stddef.h>
#include <stdint.h>

#define HELD __attribute__((noinline, used))

HELD uint64_t held_words(uint64_t x, uint32_t y) {
  volatile uint64_t first = x ^ UINT64_C(0x506);
  volatile uint32_t second = y * 3u;
  return first + second;
}

HELD uint32_t held_gate(uint32_t a, uint32_t b) {
  if (a > 124u)
    return b + a;
  return b ^ a;
}

HELD uint32_t held_loop(uint32_t count) {
  uint32_t value = 17;
  while (count)
    value = (value * 5u) ^ count--;
  return value;
}

HELD uint32_t held_external_memory(const uint32_t *values, size_t count) {
  uint32_t result = 0;
  for (size_t i = 0; i < count; i++)
    result ^= values[i] * 3u;
  return result;
}

HELD double held_floating(double a, double b) {
  return (a - b) * (a + b);
}
