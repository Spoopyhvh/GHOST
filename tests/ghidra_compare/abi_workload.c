#include "harness.h"
#include "cases.h"

static void workload(void) {
    static const Word values[] = {0, 1, 127, 128, 255, 32768, 65535, UINT64_MAX, 0xabcdef0123456789ull};
    for (unsigned i = 0; i < 24; i++) {
        Word a = i < sizeof values / sizeof *values ? values[i] : rnd();
        Word b = (rnd() & ~(Word)1) | (i & 1), c = rnd();
        SHOW("join", joined(a,b,c));
        SHOW("loop", looped(a,b,i%5));
        SHOW("varargs", variable(a,b,c));
        SHOW("stack", stack10(a,b,c,b,a,c,b,a,c,a));
        SHOW("spill", spill(a,b));
        Triple t = triple(a,b);
        BYTES("triple", &t, sizeof t);
        SHOW("consume", consume(a,b));
        SHOW("narrow", narrow(a,b,c,b >> 5));
        SHOW("widen", widen(a,b));
    }
}
