#include "harness.h"
#include "lib/lz4.h"

static void require(int ok) {
    if (!ok) _exit(20);
}

static void workload(void) {
    const int lengths[] = {0, 1, 3, 7, 13, 15, 16, 31, 127, 255, 256, 513, 2048, 4096, 8192};
    char src[8192], packed[LZ4_COMPRESSBOUND(8192)], decoded[8192];
    LZ4_stream_t *stream = LZ4_createStream();
    require(stream != NULL);
    for (int pattern = 0; pattern < 4; pattern++) {
        for (int i = 0; i < sizeof src; i++)
            src[i] = pattern == 0 ? 0 : pattern == 1 ? (i % 13) :
                     pattern == 2 ? rnd() & 255 : (i / 33 + (rnd() & 3)) & 255;
        for (int j = 0; j < sizeof lengths / sizeof *lengths; j++) {
            int n = lengths[j], bound = LZ4_compressBound(n);
            require(bound > 0 && bound <= sizeof packed);
            SHOW("bound", bound);
            for (int fast = 0; fast <= 1; fast++) {
                memset(packed, 0, sizeof packed);
                int z = fast ? LZ4_compress_fast(src, packed, n, bound, 4)
                             : LZ4_compress_default(src, packed, n, bound);
                require(z > 0 && z <= bound);
                BYTES("block", packed, z);
                memset(decoded, 0xa5, sizeof decoded);
                int m = LZ4_decompress_safe(packed, decoded, z, n);
                require(m == n && !memcmp(decoded, src, n));
                BYTES("decoded", decoded, sizeof decoded);
                memset(decoded, 0xa5, sizeof decoded);
                int partial = LZ4_decompress_safe_partial(packed, decoded, z, n / 2, n);
                require(partial == n / 2 && !memcmp(decoded, src, partial));
                BYTES("partial", decoded, partial);
                if (n > 1) {
                    int short_result = LZ4_decompress_safe(packed, decoded, z, n - 1);
                    require(short_result < 0);
                    SHOW("short", short_result);
                }
            }
        }
        LZ4_resetStream_fast(stream);
        for (int at = 0; at < sizeof src; at += 1024) {
            int z = LZ4_compress_fast_continue(stream, src + at, packed, 1024, sizeof packed, 1);
            require(z > 0 && z <= sizeof packed);
            BYTES("stream", packed, z);
            int m = LZ4_decompress_safe_usingDict(packed, decoded + at, z, 1024, decoded, at);
            require(m == 1024 && !memcmp(decoded + at, src + at, 1024));
            BYTES("chunk", decoded + at, m);
        }
    }
    SHOW("free", LZ4_freeStream(stream));
}
