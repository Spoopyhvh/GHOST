#pragma once
#include <stdint.h>

typedef uint64_t Word;
typedef struct { Word lo, hi; } AbiPair;
typedef struct { Word x, y, z; } AbiLarge;

/* No padding bytes enter the comparison, even at odd sizes. */
#define ABI_WIDTHS(F) F(1) F(2) F(3) F(4) F(5) F(6) F(7) F(8) \
                      F(9) F(10) F(11) F(12) F(13) F(14) F(15) F(16)
#define ABI_DECLARE(N) \
    typedef struct { uint8_t data[N]; } AbiBytes##N; \
    _Static_assert(sizeof(AbiBytes##N) == N, "unexpected padding"); \
    AbiBytes##N bytes_##N(Word a, Word b);
ABI_WIDTHS(ABI_DECLARE)
#undef ABI_DECLARE

Word use_bytes15(Word, Word);
Word pair_regs(AbiPair, Word);
Word pair_after5(Word, Word, Word, Word, Word, AbiPair, Word);
Word pair_after7(Word, Word, Word, Word, Word, Word, Word, AbiPair, Word);
Word pair_after8(Word, Word, Word, Word, Word, Word, Word, Word, AbiPair);
Word large_value(AbiLarge, Word);
Word mixed_pointers(Word, const Word *, Word, Word, Word, Word, const Word *, Word, Word *, Word);
Word packed_stack(Word, Word, Word, Word, Word, Word, Word, Word, uint8_t, int8_t, uint16_t, uint32_t, Word);

Word send_after5(Word, Word, Word);
Word send_after7(Word, Word, Word);
Word send_after8(Word, Word, Word);
Word send_large(Word, Word, Word);
Word send_pointers(Word, Word, Word);
Word send_packed(Word, Word, Word);

#ifdef ABI_WORKLOAD
static void aggregates(Word a, Word b, Word c) {
#define ABI_RETURN(N) do { \
        AbiBytes##N r = bytes_##N(a, b); \
        BYTES("bytes_" #N, r.data, sizeof r.data); \
    } while (0);
    ABI_WIDTHS(ABI_RETURN)
#undef ABI_RETURN
    SHOW("use_bytes15", use_bytes15(a, b));
    AbiPair p = {a, b};
    AbiLarge large = {a, b, c};
    SHOW("pair_regs", pair_regs(p, c));
    SHOW("pair_after5", pair_after5(a, b, c, a+1, b+2, p, c+3));
    SHOW("pair_after7", pair_after7(a, b, c, a+1, b+2, c+3, a+4, p, b+5));
    SHOW("pair_after8", pair_after8(a, b, c, a+1, b+2, c+3, a+4, b+5, p));
    SHOW("large_value", large_value(large, c+7));
    Word out = 0;
    SHOW("mixed_pointers", mixed_pointers(a, &c, b, c, a+1, b+2, &a, c+3, &out, b+4));
    SHOW("written", out);
    SHOW("packed_stack", packed_stack(a,b,c,a,b,c,a,b, a, (int)(b & 255) - 128, c, b >> 8, a+c));
    SHOW("send_after5", send_after5(a,b,c));
    SHOW("send_after7", send_after7(a,b,c));
    SHOW("send_after8", send_after8(a,b,c));
    SHOW("send_large", send_large(a,b,c));
    SHOW("send_pointers", send_pointers(a,b,c));
    SHOW("send_packed", send_packed(a,b,c));
}
#endif
