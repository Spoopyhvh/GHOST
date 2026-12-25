#include "harness.h"
#include "sds.h"

static void require(int ok) {
    if (!ok) _exit(20);
}

static void show(sds value) {
    require(value != NULL);
    size_t n = sdslen(value);
    require(n <= 1024 * 1024 && value[n] == 0);
    BYTES("string", value, n);
    SHOW("free bytes", sdsavail(value));
}

static void binary(size_t size) {
    unsigned char input[65536];
    for (size_t i = 0; i < size; ++i)
        input[i] = i % 11 ? (unsigned char)rnd() : 0;
    sds value = sdsnewlen(input, size);
    show(value);
    require(sdslen(value) == size && !memcmp(value, input, size));
    sds copy = sdsdup(value);
    require(copy && sdscmp(copy, value) == 0);
    value = sdsMakeRoomFor(value, 4);
    require(value && sdsavail(value) >= 4);
    memcpy(value + size, "TAIL", 4);
    sdsIncrLen(value, 4);
    show(value);
    SHOW("compare", sdscmp(value, copy));
    value = sdsRemoveFreeSpace(value);
    show(value);
    sdsrange(value, -4, -1);
    require(sdslen(value) == 4 && !memcmp(value, "TAIL", 4));
    value = sdsgrowzero(value, 13);
    show(value);
    value = sdscatlen(value, input, size);
    show(value);
    sdsclear(value);
    require(sdslen(value) == 0);
    value = sdscatsds(value, copy);
    show(value);
    require(sdscmp(copy, value) == 0);
    value = sdscpylen(value, "a\0bc", 4);
    show(value);
    sdsupdatelen(value);
    require(sdslen(value) == 1);
    sdsfree(value);
    sdsfree(copy);
}

static void workload(void) {
    const size_t sizes[] = {0, 1, 7, 30, 31, 32, 33, 254, 255, 256, 257, 4096, 65535, 65536};
    for (size_t i = 0; i < sizeof sizes / sizeof *sizes; i++)
        binary(sizes[i]);

    const char *lines[] = {"one two three", "\"a b\" '' 'c d'", "one \"a\\x00b\"",
                           "  left   right  ", "a \"b\\n\\t\\x41\"", "plain"};
    for (size_t i = 0; i < sizeof lines / sizeof *lines; i++) {
        int count = 0;
        sds *words = sdssplitargs(lines[i], &count);
        require(words && count > 0 && count <= 3);
        SHOW("argc", count);
        sds joined = sdsjoinsds(words, count, "::", 2);
        show(joined);
        int chunks = 0;
        sds *parts = sdssplitlen(joined, sdslen(joined), "::", 2, &chunks);
        require(parts && chunks == count);
        sds quoted = sdsempty();
        for (int j = 0; j < count; j++) {
            require(sdscmp(parts[j], words[j]) == 0);
            quoted = sdscatrepr(quoted, words[j], sdslen(words[j]));
            show(quoted);
        }
        sdsfree(quoted);
        sdsfree(joined);
        sdsfreesplitres(parts, chunks);
        sdsfreesplitres(words, count);
    }
    const long long numbers[] = {-9000000000000000000LL, -1234, -1, 0, 1, 99, 2147483648LL};
    for (size_t i = 0; i < sizeof numbers / sizeof *numbers; i++) {
        sds num = sdsfromlonglong(numbers[i]);
        show(num);
        sds text = sdsnew("  #MiXeD#  ");
        text = sdstrim(text, " #");
        sdstolower(text);
        require(!strcmp(text, "mixed"));
        sdstoupper(text);
        text = sdsmapchars(text, "IE", "13", 2);
        require(!strcmp(text, "M1X3D"));
        text = sdscat(text, ":");
        text = sdscatfmt(text, "%S/%I", num, numbers[i]);
        show(text);
        text = sdscpy(text, "v=");
        text = sdscatprintf(text, "%lld", numbers[i]);
        show(text);
        require(!strcmp(text + 2, num));
        sdsfree(text);
        sdsfree(num);
    }
    char *items[] = {"red", "", "blue", "green"};
    sds all = sdsjoin(items, 4, ",");
    show(all);
    require(!strcmp(all, "red,,blue,green"));
    sdsfree(all);
}
