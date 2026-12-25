"""Seeded control-flow and memory cases for abi_matrix.py --group random --paths."""
import random

FAMILIES = ("switch", "nested", "linked", "string", "chain", "returns")


def generate(seed):
    if type(seed) is not int or seed < 0:
        raise ValueError("seed must be a nonnegative integer")
    family = FAMILIES[seed % len(FAMILIES)]
    rng = random.Random(seed)
    x, y, z = rng.sample("abc", 3)
    aux, tag = f"aux_{seed}", f"Tag_{seed}"
    op, combine = rng.sample("+-*^", 2)
    shift = rng.randrange(1, 64)
    k = f"{rng.getrandbits(32) | 1}ull"
    helper = ""
    if family == "switch":
        width = rng.randint(6, 12)
        # Leave room for both sparse cases and the default arm.
        keys = list(range(width)) + [21, 30]
        if rng.getrandbits(1):
            keys = sorted(rng.sample(range(29), width))
        arms = []
        for key in keys:
            n = rng.randrange(1, 64)
            action = rng.choice([
                f"return ({y} >> {n}) {op} ({z} + {k});",
                f"r += ({z} << {n}) ^ {y}; break;",
                f"r = ({y} - {n}ull) * ({z} | 1ull); break;",
                f"r ^= {z} < {y} ? {z} : ({y} << {n}); break;",
            ])
            arms.append(f"    case {key}: {action}")
        body = f"""
    Word r = {y} ^ {k};
    switch ({x} & 31) {{
{chr(10).join(arms)}
    default: r = {z} {combine} {y};
    }}
    return r {op} {x};"""
    elif family == "nested":
        # The two 32-bit lanes occupy one word. No structure padding is read.
        count = rng.choice([2, 3, 4])
        by_value = rng.getrandbits(1)
        decl, addr = (f"{tag} v", "&v") if by_value else (f"{tag} *p", "p")
        arg = "t" if by_value else "&t"
        helper = f"""
typedef struct {{
    struct {{ uint32_t lane[2]; Word value; }} rows[{count}];
}} {tag};
KEEP Word {aux}({decl}, unsigned i, unsigned j) {{
    {tag} *s = {addr};
    s->rows[i].value {op}= (Word)s->rows[j].lane[i & 1] + {k};
    s->rows[j].lane[j & 1] ^= (uint32_t)s->rows[i].value;
    return s->rows[j].value {combine} (Word)s->rows[i].lane[j & 1];
}}"""
        body = f"""
    {tag} t;
    for (unsigned i = 0; i < {count}; ++i) {{
        t.rows[i].lane[0] = (uint32_t)({x} >> i);
        t.rows[i].lane[1] = (uint32_t)({y} << i);
        t.rows[i].value = {z} {combine} ({k} * (i+1));
    }}
    unsigned j = {x} % {count}, k = {y} % {count};
    Word result = {aux}({arg}, j, k);
    return (result + t.rows[j].value) ^ (Word)t.rows[k].lane[k & 1];"""
    elif family == "linked":
        # A back edge is legal but the traversal budget is always finite.
        count = rng.randint(3, 6)
        helper = f"""
typedef struct {tag} {{ Word value; struct {tag} *next; }} {tag};
KEEP Word {aux}({tag} *p, unsigned left, Word mask) {{
    Word r = {k};
    while (p && left) {{
        --left;
        r = (r {op} p->value) {combine} (mask >> left);
        if (r & 1) p->value ^= r;
        p = p->next;
    }}
    return r;
}}"""
        body = f"""
    {tag} nodes[{count}];
    for (unsigned i = 0; i < {count}; ++i) {{
        nodes[i].value = {x} + ({y} >> i);
        nodes[i].next = i + 1 == {count} ? 0 : &nodes[i+1];
    }}
    if ({z} & 1) nodes[{count-1}].next = &nodes[{x} % {count}];
    Word result = {aux}(nodes, ({y} & 15), {z});
    return result ^ nodes[{z} % {count}].value;"""
    elif family == "string":
        # A zero sentinel follows at most 15 nonzero bytes.
        marker = rng.randrange(65, 96)
        helper = f"""
KEEP Word {aux}(const unsigned char *p, Word r) {{
    while (*p) {{
        unsigned char ch = *p++;
        if (ch == {marker}) break;
        if (ch & 1) r = (r {op} {k}) ^ ch;
        else r = ((r >> {shift}) | (r << {64-shift})) {combine} ch;
    }}
    return r;
}}"""
        body = f"""
    unsigned char text[16];
    unsigned n = {x} & 15;
    for (unsigned i = 0; i < n; ++i) text[i] = 65 + (({y} >> (i * 3)) & 31);
    text[n] = 0;
    return {aux}(text, {z}) ^ n;"""
    elif family == "chain":
        # Keep every link observable and give each a distinct symbol.
        steps = rng.randint(3, 5)
        prev = f"leaf_{seed}"
        helper = f"KEEP Word {prev}(Word x, Word y, Word z) {{ return (x {op} y) ^ z; }}\n"
        for i in range(steps - 1):
            name = f"link{i}_{seed}"
            args = ", ".join(rng.sample(["x", "y", f"z + {k}"], 3))
            expr = f"{prev}({args})"
            if rng.getrandbits(1):
                expr += f" {combine} (x >> {rng.randrange(1,64)})"
            helper += f"KEEP Word {name}(Word x, Word y, Word z) {{ return {expr}; }}\n"
            prev = name
        body = f"""
    Word r = {prev}({x}, {y}, {z});
    return (r {op} {z}) ^ {y};"""
    else:
        # Distinct exits and both halves of a register pair remain observable.
        helper = f"""
typedef struct {{ Word lo, hi; }} {tag};
KEEP {tag} {aux}(Word x, Word y, Word z) {{
    if (!x) return ({tag}){{y, z}};
    if (x < y) return ({tag}){{x {op} {k}, z ^ y}};
    if (z & 1) return ({tag}){{x >> {shift}, y + x}};
    return ({tag}){{z {combine} y, x ^ {k}}};
}}"""
        body = f"""
    {tag} pair = {aux}({x}, {y}, {z});
    if (!pair.lo) return pair.hi;
    return pair.lo ^ (pair.hi * 3);"""
    program = f"""#include <stdint.h>
typedef uint64_t Word;
#define KEEP __attribute__((noinline))
{helper}
KEEP Word fuzz_{seed}(Word a, Word b, Word c) {{{body}
}}
#undef KEEP
"""
    stmt = f'extern Word fuzz_{seed}(Word, Word, Word); SHOW("fuzz_{seed}", fuzz_{seed}(a, b, c));'
    return program, stmt
