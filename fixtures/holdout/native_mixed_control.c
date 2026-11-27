#include <stdint.h>

__attribute__((noinline)) uint64_t tide64(uint64_t x, uint64_t y) {
    uint64_t t = x + (y ^ UINT64_C(0x71));
    return (t ^ (t >> 5)) - y;
}

__attribute__((noinline)) uint64_t narrow_score(uint64_t x, uint64_t y) {
    uint16_t lane = (uint16_t)(x + y);
    uint8_t low = (uint8_t)(lane ^ (lane >> 9));
    return (uint64_t)lane * 13u + low;
}

__attribute__((noinline)) uint64_t choose_gap(uint64_t x, uint64_t y) {
    if (x < y) {
        if ((x ^ y) & 1u) return y - x + 3u;
        return y - x;
    }
    return x == y ? 0u : (x - y) ^ 5u;
}

__attribute__((noinline)) uint64_t weave_rows(uint64_t x, uint64_t y) {
    uint64_t acc = y;
    for (unsigned row = 0; row < (x & 7u); ++row) {
        for (unsigned col = 0; col <= row; ++col) {
            if (((row ^ col) & 3u) == (y & 3u)) continue;
            acc += (row + 1u) * (col + 2u);
            if ((acc & 15u) == 1u) break;
        }
        if ((acc & 7u) == 5u) return acc ^ row;
    }
    return acc;
}

__attribute__((noinline)) uint64_t lane_read(const uint32_t *data, uint64_t slot) {
    return (uint64_t)data[slot & 3u] + data[(slot + 1u) & 3u];
}

__attribute__((noinline)) double float_pair(double x, double y) {
    return x * 0.5 - y * 1.25;
}

typedef uint64_t (*unary)(uint64_t);
__attribute__((noinline)) uint64_t apply_nested(unary transform, uint64_t x) {
    return transform(transform(x)) + (x ^ 7u);
}
