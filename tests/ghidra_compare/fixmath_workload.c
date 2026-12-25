#include "harness.h"
#include "libfixmath/fix16.h"

static void require(int ok) {
    if (!ok) _exit(20);
}

static void workload(void) {
    /* Raw Q16.16 values near zero, exact units, halves and fractions. */
    const fix16_t anchors[] = {-8 * 65536, -65537, -65536, -32768, -1, 0, 1,
                               32767, 32768, 65535, 65536, 65537, 8 * 65536};
    for (int i = 0; i < 160; i++) {
        fix16_t x = i < sizeof anchors / sizeof *anchors ? anchors[i]
                            : (int)(rnd() % (16 * 65536 + 1)) - 8 * 65536;
        fix16_t y = (int)(rnd() % (7 * 65536)) + 32768;
        if (i % 2) y = -y;
        fix16_t sum = fix16_add(x, y), diff = fix16_sub(x, y);
        require(sum == x + y && diff == x - y);
        SHOW("sum", sum);
        SHOW("difference", diff);
        SHOW("product", fix16_mul(x, y));
        SHOW("quotient", fix16_div(x, y));
        SHOW("remainder", fix16_mod(x, y));
        SHOW("lerp8", fix16_lerp8(x, y, (uint8_t)rnd()));
        SHOW("lerp16", fix16_lerp16(x, y, (uint16_t)rnd()));
        SHOW("lerp32", fix16_lerp32(x, y, (uint32_t)rnd()));
        fix16_t angle = x / 4, unit = x / 9;
        SHOW("sine", fix16_sin(angle));
        SHOW("cosine", fix16_cos(angle));
        SHOW("tangent", fix16_tan(angle));
        SHOW("sine approximation", fix16_sin_parabola(angle));
        SHOW("arcsine", fix16_asin(unit));
        SHOW("arccosine", fix16_acos(unit));
        SHOW("arctangent", fix16_atan(x));
        SHOW("quadrant", fix16_atan2(x, y));
        fix16_t positive = y < 0 ? -y : y;
        SHOW("root", fix16_sqrt(positive));
        SHOW("exp", fix16_exp(angle));
        SHOW("log", fix16_log(positive));
        SHOW("log2", fix16_log2(positive));
        SHOW("slog2", fix16_slog2(positive));
        char decimal[32];
        fix16_to_str(x, decimal, i % 6);
        TEXT("decimal", decimal);
        SHOW("parsed", fix16_from_str(decimal));
    }
    require(fix16_sqrt(4 * fix16_one) == 2 * fix16_one);
    require(fix16_mul(-fix16_one, fix16_one) == -fix16_one);
    require(fix16_from_str("1.5") == 98304);
    const fix16_t extremes[] = {fix16_maximum, -fix16_maximum};
    for (int i = 0; i < 2; i++) {
        fix16_t x = extremes[i];
        SHOW("saturated add", fix16_sadd(x, x));
        SHOW("saturated sub", fix16_ssub(x, -x));
        SHOW("saturated mul", fix16_smul(x, 2 * fix16_one));
        SHOW("saturated div", fix16_sdiv(x, fix16_one / 2));
    }
}
