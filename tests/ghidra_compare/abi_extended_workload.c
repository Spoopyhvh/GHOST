#include "harness.h"
#define ABI_WORKLOAD
#include "aggregate.h"
#include "operations.h"
#include "calls.h"

static void workload(void) {
    Callback table[] = {left, right};
    const Word edge[] = {0, 1, 2, 7, 15, 31, 63, 127, 128, 255, 256, 32767, 32768,
                         65535, 65536, INT32_MAX, UINT32_MAX, INT64_MAX, 1ull << 63, UINT64_MAX};
    for (unsigned i = 0; i < 48; ++i) {
        Word a = i < sizeof edge / sizeof *edge ? edge[i] : rnd();
        Word b = rnd(), c = rnd();
        SHOW("callback", callback(table[i&1], a,b));
        SHOW("table", dispatch(table, a,b));
        SHOW("recursion", recursive(a,i%8));
        SHOW("nested", nested(a,b,i%5));
        SHOW("local", varlocal(a,b));
        char buf[96] = {0};
        SHOW("import", varimport(buf,a,b));
        BYTES("formatted", buf, sizeof buf);
        aggregates(a,b,c);
        operations(a,b,c);
    }
}
