#include "aggregate.h"
#include <string.h>

#define KEEP __attribute__((noinline))

#define ABI_BUILD(N) \
    KEEP AbiBytes##N bytes_##N(Word a, Word b) { \
        Word words[] = {a ^ (b << 1), b + 3*a}; \
        AbiBytes##N result; \
        memcpy(result.data, words, N); \
        return result; \
    }
ABI_WIDTHS(ABI_BUILD)

KEEP Word use_bytes15(Word a, Word b) {
    AbiBytes15 r = bytes_15(a, b);
    return r.data[1] + 3u*r.data[8] + 5u*r.data[14];
}

KEEP Word pair_regs(AbiPair p, Word k) {
    return p.lo ^ (3*p.hi + k);
}

/* Leave one integer register free on x86-64, then ARM64. The pair may
   spill as a unit while the following scalar still fits in a register. */
KEEP Word pair_after5(Word a, Word b, Word c, Word d, Word e, AbiPair p, Word k) {
    return a + 2*b + 3*c + 4*d + 5*e + 6*p.lo + 7*p.hi + 8*k;
}
KEEP Word pair_after7(Word a, Word b, Word c, Word d, Word e, Word f, Word g, AbiPair p, Word k) {
    return a + 2*b + 3*c + 4*d + 5*e + 6*f + 7*g + 8*p.lo + 9*p.hi + 10*k;
}
KEEP Word pair_after8(Word a, Word b, Word c, Word d, Word e, Word f, Word g, Word h, AbiPair p) {
    return a + 2*b + 3*c + 4*d + 5*e + 6*f + 7*g + 8*h + 9*p.lo + 10*p.hi;
}
KEEP Word large_value(AbiLarge v, Word k) {
    return v.x + 3*v.y + 5*v.z + k;
}
KEEP Word mixed_pointers(Word a, const Word *b, Word c, Word d, Word e, Word f,
                         const Word *g, Word h, Word *out, Word j) {
    *out = a + 2*(*b) + 3*c + 4*d + 5*e + 6*f + 7*(*g) + 8*h;
    return *out ^ j;
}
KEEP Word packed_stack(Word a, Word b, Word c, Word d, Word e, Word f, Word g, Word h,
                       uint8_t i, int8_t j, uint16_t k, uint32_t l, Word m) {
    return a + 2*b + 3*c + 4*d + 5*e + 6*f + 7*g + 8*h + 9*i + 10*j + 11*k + 12ull*l + 13*m;
}

KEEP Word send_after5(Word a, Word b, Word c) {
    AbiPair p = {a+b, b^c};
    return pair_after5(a,b,c,a+1,b+2,p,c+3) ^ a;
}
KEEP Word send_after7(Word a, Word b, Word c) {
    AbiPair p = {a+b, b^c};
    return pair_after7(a,b,c,a+1,b+2,c+3,a+4,p,b+5) ^ b;
}
KEEP Word send_after8(Word a, Word b, Word c) {
    AbiPair p = {a+b, b^c};
    return pair_after8(a,b,c,a+1,b+2,c+3,a+4,b+5,p) ^ c;
}
KEEP Word send_large(Word a, Word b, Word c) {
    AbiLarge v = {a*b, b^c, c+a};
    return large_value(v, b+1) ^ a;
}
KEEP Word send_pointers(Word a, Word b, Word c) {
    Word out = 0;
    Word r = mixed_pointers(a,&c,b,c,a+1,b+2,&a,c+3,&out,b+4);
    return r + 3*out;
}
KEEP Word send_packed(Word a, Word b, Word c) {
    return packed_stack(a,b,c,a+1,b+2,c+3,a+4,b+5, a, (int)(b & 255) - 128, c, a >> 7, b+c) ^ a;
}
