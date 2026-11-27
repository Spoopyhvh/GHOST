#include <stdint.h>

static volatile uint32_t ghost_debug_counter;
__attribute__((noinline)) static uint32_t ghost_debug_mix(uint32_t input) {
  uint32_t value = input * 3u;
  ghost_debug_counter = value + 7u;
  return ghost_debug_counter;
}

int main(void) {
  return ghost_debug_mix(5u) == 22u ? 0 : 1;
}
