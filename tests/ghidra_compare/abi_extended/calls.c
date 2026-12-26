#include "calls.h"
#include <stdarg.h>
#include <stdio.h>

#define KEEP __attribute__((noinline))
KEEP Word left(Word x, Word y) { return x + y * 47; }
KEEP Word right(Word x, Word y) { return (x ^ y) + 9; }
KEEP Word callback(Callback f, Word x, Word y) {
    Word value = f(x, y);
    return y ^ (value + 5);
}
KEEP Word dispatch(Callback const *table, Word x, Word y) {
    return table[x & 1](x, y) + y;
}
KEEP Word recursive(Word x, unsigned n) {
    if (!n) return x;
    if (!(x & 7)) return x >> 3;
    return left(recursive(x * 3 + 5, n - 1), x);
}
KEEP Word nested(Word x, Word y, unsigned n) {
    if (!n) return x;
    Word v = y;
    for (unsigned i = 0; i < n; i++) {
        Word keep = left(v, x);
        for (unsigned j = 0; j < i; j++)
            v = right(left(v, j), y + i);
        v += keep;
    }
    return right(v, x) ^ y;
}
static KEEP Word va_mix(unsigned n, ...) {
    va_list ap;
    va_start(ap, n);
    Word result = 0;
    for (unsigned i = 0; i < n; ++i) {
        int small = va_arg(ap, int);
        Word big = va_arg(ap, Word);
        result = (result * 11 + big) ^ (Word)small;
    }
    va_end(ap);
    return result;
}
KEEP Word varlocal(Word x, Word y) {
    return va_mix(2, (int)(x & 255) - 128, y, (int)(y & 65535), x) ^ x;
}
KEEP Word varimport(char *buf, Word x, Word y) {
    return snprintf(buf, 96, "%d/%llu/%u/%llu", (int)(x & 255) - 128,
                    (unsigned long long)y, (unsigned)(y & 65535), (unsigned long long)x);
}
