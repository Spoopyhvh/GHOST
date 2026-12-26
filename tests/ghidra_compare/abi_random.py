"""Deterministic integer and ABI stress programs. A seed reproduces one translation unit."""
import random


def generate(seed):
    """Return C source and a workload statement for Word inputs a, b and c."""
    if type(seed) is not int or seed < 0:
        raise ValueError("seed must be a nonnegative integer")
    rng = random.Random(seed)
    # Cycle through shapes so even short consecutive batches cover different
    # calling conventions. Operand order, constants and expressions vary within each.
    kind = seed % 12
    aux, alt, tag = f"aux_{seed}", f"alt_{seed}", f"Record_{seed}"
    x, y, z = rng.sample("abc", 3)
    k = f"{rng.getrandbits(32) | 1}ull"
    width = rng.choice([8, 16, 32, 64])
    relation = rng.choice(["<", "<=", ">", ">=", "==", "!="])
    typ = rng.choice(["uint", "int"]) + f"{width}_t"
    op = rng.choice(["+", "-", "*", "^"])
    # Arithmetic is on unsigned Word, even when a test compares narrow operands.
    condition = f"({typ}){x} {relation} ({typ}){y}"
    base = f"(({condition}) ? ({z} {op} {k}) : ({x} ^ {y}))"
    helper = ""
    if kind == 0:
        # Both operands of signed division are representable, denominator positive.
        div = rng.choice(["/", "%"])
        body = f"""
    int64_t p = (int64_t)({x} >> 1) - INT64_C(4611686018427387904);
    int64_t q = (int64_t)(({z} >> 1) | 1);
    Word r = (Word)(p {div} q) ^ ({y} {div} ({x} | 1));"""
    elif kind == 1:
        body = f"""
    unsigned n = {x} & 63;
    Word rotate = ({y} << n) | ({y} >> ((64 - n) & 63));
    unsigned __int128 product = (unsigned __int128)rotate * ({z} ^ {k});
    Word r = (Word)(product >> 64) ^ (Word)product;"""
    elif kind == 2:
        bits = rng.randrange(1, 31)
        body = f"""
    struct {{ unsigned low:{bits}, high:{32-bits}; }} v = {{ (unsigned){x}, (unsigned){y} }};
    v.low ^= (unsigned){z};
    Word r = ((Word)v.high << {bits}) | v.low;"""
    elif kind == 3:
        # Every byte starts initialized. Only memmove receives overlapping regions.
        offset = rng.randrange(1, 8)
        body = f"""
    unsigned char bytes[16];
    memset(bytes, (int)({z} & 255), sizeof bytes);
    memcpy(bytes, &{x}, 8);
    memmove(bytes + {offset}, bytes, 8);
    Word r;
    memcpy(&r, bytes + ({y} & 7), 8);"""
    elif kind == 4:
        helper = f"static volatile Word state_{seed};"
        body = f"""
    state_{seed} = {x} {op} {k};
    Word r = state_{seed};
    if ({condition}) state_{seed} = r ^ {z};
    r += state_{seed};"""
    elif kind == 5:
        helper = f"""
KEEP Word {aux}(Word x, Word y) {{ return x {op} (y + {k}); }}
KEEP Word {alt}(Word x, Word y) {{ return y ^ (x * {k}); }}"""
        body = f"""
    Word (*table[])(Word, Word) = {{ {aux}, {alt} }};
    Word r = table[{x} & 1]({y}, {z});
    r += table[({x} ^ 1) & 1]({z}, r);"""
    elif kind == 6:
        helper = f"""
KEEP Word {aux}(Word v, unsigned n) {{
    if (!n) return v ^ {k};
    return (v >> n) + {aux}(v {op} {k}, n - 1);
}}"""
        body = f"\n    Word r = {aux}({x}, {y} & 7) ^ {z};"
    elif kind == 7:
        helper = f"KEEP Word {aux}(Word v, Word w) {{ return (v {op} w) ^ {k}; }}"
        body = f"""
    Word r = {x};
    for (unsigned i = 0; i <= ({y} & 3); ++i)
        for (unsigned j = 0; j <= ({z} & 3); ++j) {{
            Word t = {aux}(r, {z} + j);
            r = {aux}(t, {y} + i) ^ r;
        }}"""
    elif kind == 8:
        fields = rng.choice([2, 3])
        extra = f", v.a ^ {k}" if fields == 3 else ""
        helper = f"""
typedef struct {{ Word a, b{', c' if fields == 3 else ''}; }} {tag};
KEEP {tag} {aux}({tag} v, Word t) {{
    return ({tag}){{ v.b {op} t, v.a + t{extra} }};
}}"""
        body = f"""
    {tag} v = {{ {x}, {y}{', ' + z if fields == 3 else ''} }};
    v = {aux}(v, {z});
    Word r = v.a ^ v.b{' ^ v.c' if fields == 3 else ''};"""
    elif kind == 9:
        helper = f"""
KEEP Word {aux}(Word a, Word b, Word c, Word d, Word e, Word f, Word g, Word h,
                uint8_t i, uint16_t j, const Word *p, uint32_t t) {{
    return (a + b + c + d) ^ (e + f + g + h) ^ (*p {op} i) ^ ((Word)j * t);
}}"""
        body = f"\n    Word r = {aux}({x}, {y}, {z}, a, b, c, {k}, a, b, c, &{z}, {x});"
    elif kind == 10:
        helper = f"""
KEEP Word {aux}(Word v, ...) {{
    va_list ap;
    va_start(ap, v);
    int t = va_arg(ap, int);
    Word w = va_arg(ap, Word);
    unsigned u = va_arg(ap, unsigned);
    va_end(ap);
    return (v {op} (Word)t) ^ (w + u);
}}"""
        body = f"\n    Word r = {aux}({x}, (uint8_t){y}, {z}, (unsigned){x});"
    else:
        body = f"""
    char text[64];
    int n = snprintf(text, sizeof text, "%u-%llu", (unsigned){x}, (unsigned long long){y});
    Word r = n > 0 && n < 64 ? (unsigned char)text[{z} % (Word)n] : 0;"""
    program = f"""#include <stdint.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
typedef uint64_t Word;
#define KEEP __attribute__((noinline))
{helper}
KEEP Word fuzz_{seed}(Word a, Word b, Word c) {{{body}
    return r {op} {base};
}}
#undef KEEP
"""
    stmt = f'extern Word fuzz_{seed}(Word, Word, Word); SHOW("fuzz_{seed}", fuzz_{seed}(a, b, c));'
    return program, stmt
