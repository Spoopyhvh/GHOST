typedef unsigned long long U64;

typedef struct {
    U64 values[2];
    U64 checksum;
} Sample;

static volatile U64 adjustment = 3;
static volatile U64 completions[8192];

__attribute__((noinline, used))
U64 ghost_adjust(Sample *sample, U64 scale) {
    const U64 previous = sample->values[1];
    const U64 next = (sample->values[0] + adjustment) * scale;
    sample->values[1] = next;
    sample->checksum = previous ^ next;
    completions[8191] += 1;
    return sample->checksum + completions[8191];
}

#ifdef GHOST_NATIVE_ORACLE
#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    U64 values[3];
    for (int index = 0; index < 3; ++index) {
        char *end;
        errno = 0;
        values[index] = strtoull(argv[index + 1], &end, 16);
        if (errno || end == argv[index + 1] || *end) return 2;
    }
    Sample sample = {{values[0], values[1]}, 0};
    U64 result = ghost_adjust(&sample, values[2]);
    printf("%llx %llx %llx %llx\n", sample.values[0], sample.values[1],
           sample.checksum, result);
    return 0;
}
#endif
