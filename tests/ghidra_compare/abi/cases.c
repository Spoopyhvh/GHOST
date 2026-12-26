#include "cases.h"
#include <stdarg.h>

#define KEEP __attribute__((noinline))
static KEEP Word mix(Word a, Word b, Word c) {
    return a * 13 + b * 7 + c;
}
KEEP Word joined(Word a, Word b, Word c) {
    if (b & 1) a = mix(a, c, b);
    return mix(a, b, c) ^ b;
}
KEEP Word looped(Word a, Word b, unsigned n) {
    for (unsigned i = 0; i < n; i++)
        a = mix(a, b, i);
    return a ^ b;
}
static KEEP Word sum_args(unsigned n, ...) {
    va_list args;
    va_start(args, n);
    Word result = 0;
    for (unsigned i = 0; i < n; i++)
        result = 3 * result + va_arg(args, Word);
    va_end(args);
    return result;
}
KEEP Word variable(Word a, Word b, Word c) {
    return sum_args(3, a, b, c) ^ c;
}
KEEP Word stack10(Word a, Word b, Word c, Word d, Word e, Word f, Word g, Word h, Word i, Word j) {
    return a + 2*b + 3*c + 4*d + 5*e + 6*f + 7*g + 8*h + 9*i + 10*j;
}
KEEP Word spill(Word a, Word b) {
    return stack10(a, b, a+1, b+2, a+3, b+4, a+5, b+6, a+7, b+8) ^ a;
}
KEEP Triple triple(Word a, Word b) {
    return (Triple){a ^ 17, b + a, a * b};
}
KEEP Word consume(Word a, Word b) {
    Triple t = triple(a, b);
    return t.a + 3*t.b + 5*t.c;
}
KEEP int8_t narrow(int8_t a, uint8_t b, int16_t c, uint16_t d) {
    return (int8_t)(a - b + c - d);
}
KEEP Word widen(Word a, Word b) {
    return (int64_t)narrow(a, b, a >> 9, b >> 7) + a;
}
