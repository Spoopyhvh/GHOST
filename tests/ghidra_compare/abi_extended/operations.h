#pragma once
#include <stdint.h>

typedef uint64_t Word;
typedef unsigned __int128 OpsWide;

Word ops_udiv(Word a, Word b);
Word ops_sdiv(int64_t a, int64_t b);
Word ops_shift64(Word a, unsigned n);
uint32_t ops_shift32(uint32_t a, unsigned n);
Word ops_rotate(Word a, unsigned n);
OpsWide ops_mul(Word a, Word b);
OpsWide ops_smul(int64_t a, int64_t b);
Word ops_cmp8(Word a, Word b);
Word ops_cmp16(Word a, Word b);
Word ops_cmp32(Word a, Word b);
Word ops_cmp64(Word a, Word b);
Word ops_select(Word a, Word b, Word c);
Word ops_fields(Word a, Word b, Word c);
Word ops_overlap(unsigned char *bytes, Word a, Word b);
Word ops_state(Word a, Word b);
void ops_copy(unsigned char *out, const unsigned char *src, unsigned n);
void ops_fill(unsigned char *out, unsigned byte, unsigned n);

#ifdef ABI_WORKLOAD
static void operations(Word a, Word b, Word c) {
    SHOW("unsigned division", ops_udiv(a, b));
    SHOW("signed division", ops_sdiv(a, b));
    SHOW("signed boundary", ops_sdiv(INT64_MIN, a));
    SHOW("shift64", ops_shift64(a, c));
    SHOW("shift32", ops_shift32(b, a));
    SHOW("rotate", ops_rotate(b, c));
    OpsWide product = ops_mul(a, b);
    BYTES("product", &product, sizeof product);
    product = ops_smul(a, b);
    BYTES("signed product", &product, sizeof product);
    SHOW("cmp8", ops_cmp8(a, b));
    SHOW("cmp16", ops_cmp16(a, b));
    SHOW("cmp32", ops_cmp32(a, b));
    SHOW("cmp64", ops_cmp64(a, b));
    SHOW("select", ops_select(a, b, c));
    SHOW("fields", ops_fields(a, b, c));
    unsigned char bytes[32] = {0};
    SHOW("overlap", ops_overlap(bytes, a, b));
    BYTES("overlap writes", bytes, sizeof bytes);
    SHOW("state", ops_state(a, b));
    SHOW("next state", ops_state(c, a));
    Word src[] = {b, c, a, ~a};
    ops_copy(bytes, (const unsigned char *)src, c);
    BYTES("copy", bytes, sizeof bytes);
    ops_fill(bytes, b, a);
    BYTES("fill", bytes, sizeof bytes);
}
#endif
