#include "operations.h"
#include <string.h>

#define KEEP __attribute__((noinline))

KEEP Word ops_udiv(Word a, Word b) {
    if (!b) return ~a;
    return (a / b) ^ ((a % b) * 13);
}

KEEP Word ops_sdiv(int64_t a, int64_t b) {
    if (!b || (a == INT64_MIN && b == -1)) return (Word)a;
    return (Word)(a / b) ^ ((Word)(a % b) * 17);
}

KEEP Word ops_shift64(Word a, unsigned n) {
    n &= 63;
    return (a << n) ^ (Word)((int64_t)a >> n);
}

KEEP uint32_t ops_shift32(uint32_t a, unsigned n) {
    n &= 31;
    return (a << n) ^ (a >> n);
}

KEEP Word ops_rotate(Word a, unsigned n) {
    return (a << (n & 63)) | (a >> ((0u - n) & 63));
}

KEEP OpsWide ops_mul(Word a, Word b) {
    return (OpsWide)a * b;
}

KEEP OpsWide ops_smul(int64_t a, int64_t b) {
    return (OpsWide)((__int128)a * b);
}

#define COMPARISONS(bits) \
    KEEP Word ops_cmp##bits(Word a, Word b) { \
        uint##bits##_t x = a, y = b; \
        return (x < y) | ((x == y) << 1) | (((int##bits##_t)x < (int##bits##_t)y) << 2); \
    }
COMPARISONS(8)
COMPARISONS(16)
COMPARISONS(32)
COMPARISONS(64)

KEEP Word ops_select(Word a, Word b, Word c) {
    Word x = (int64_t)a < (int64_t)b ? a : b;
    return c > x ? x + b : c - a;
}

KEEP Word ops_fields(Word a, Word b, Word c) {
    struct fields { unsigned low:5, middle:18, high:9; };
    volatile struct fields f = {a, b, c};
    f.middle ^= f.low + f.high;
    return f.low | ((Word)f.middle << 5) | ((Word)f.high << 23);
}

// The byte ranges overlap across separate calls. No copy aliases its source.
KEEP Word ops_overlap(unsigned char *bytes, Word a, Word b) {
    Word result;
    memcpy(bytes + 1, &a, sizeof a);
    memcpy(bytes + 5, &b, sizeof b);
    memcpy(&result, bytes + 3, sizeof result);
    return result;
}

static volatile Word rolling = 19;
KEEP Word ops_state(Word a, Word b) {
    Word old = rolling;
    rolling = (old ^ a) + b;
    return rolling ^ (old * 7);
}

// Both buffers have 32 bytes. Check fixed and runtime-sized operations.
KEEP void ops_copy(unsigned char *out, const unsigned char *src, unsigned n) {
    memcpy(out, src, 16);
    memcpy(out + 16, src + 16, n % 17);
}

KEEP void ops_fill(unsigned char *out, unsigned byte, unsigned n) {
    memset(out, 0, 16);
    memset(out + 16, byte & 255, n % 17);
}
