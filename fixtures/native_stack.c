#include <stdint.h>

__attribute__((noinline))
uint64_t stack_wide(uint64_t a, uint32_t b) {
  volatile uint64_t left = a;
  volatile uint32_t right = b;
  return left + right;
}

__attribute__((noinline))
uint64_t stack_changed(uint64_t a, uint32_t b) {
  volatile uint64_t left = a;
  volatile uint32_t right = b;
  return left + right + 1;
}

__attribute__((noinline))
uint64_t stack_alias(uint64_t a) {
  union { uint64_t wide; uint32_t parts[2]; } volatile object;
  object.wide = a;
  return object.parts[0];
}
