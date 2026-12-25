#include "harness.h"
#include "csv.h"

static void require(int ok) {
    if (!ok) _exit(20);
}

struct result {
    const void *expected;
    size_t size, fields, rows;
};

static void field(void *buf, size_t n, void *data) {
    struct result *r = data;
    require(n < 1024 && (buf || n == 0));
    if (r->expected)
        require(buf && n == r->size && memcmp(buf, r->expected, n) == 0);
    if (buf) {
        require(((unsigned char *)buf)[n] == 0);
        BYTES("field", buf, n);
    } else {
        SHOW("null", n);
    }
    r->fields++;
}

static void row(int terminator, void *data) {
    struct result *r = data;
    SHOW("row", terminator);
    r->rows++;
}

static int space(unsigned char c) { return c == '~'; }
static int term(unsigned char c) { return c == '!'; }
static void *bounded(void *p, size_t n) { return n <= 48 ? realloc(p, n) : NULL; }
static void release(void *p) { free(p); }

static void parse(const void *src, size_t size, size_t chunk, unsigned char quote,
                  int custom, int error, struct result *r) {
    struct csv_parser p = {0};
    require(csv_init(&p, 0) == 0);
    int opts = CSV_STRICT | CSV_STRICT_FINI | CSV_APPEND_NULL | CSV_EMPTY_IS_NULL;
    if (custom) opts |= CSV_REPALL_NL;
    require(csv_set_opts(&p, opts) == 0 && csv_get_opts(&p) == opts);
    csv_set_blk_size(&p, 13);
    csv_set_quote(&p, quote);
    csv_set_delim(&p, custom ? '|' : ',');
    require(csv_get_quote(&p) == quote && csv_get_delim(&p) == (custom ? '|' : ','));
    csv_set_free_func(&p, release);
    if (error == CSV_ENOMEM) csv_set_realloc_func(&p, bounded);
    if (custom) {
        csv_set_space_func(&p, space);
        csv_set_term_func(&p, term);
    }
    size_t offset = 0;
    while (offset < size) {
        size_t n = size - offset < chunk ? size - offset : chunk;
        size_t used = csv_parse(&p, (const unsigned char *)src + offset, n, field, row, r);
        require(used <= n);
        offset += used;
        if (used < n) break;
    }
    if (offset == size) {
        int status = csv_fini(&p, field, row, r);
        require(error ? status != 0 : status == 0);
    }
    require(csv_error(&p) == error);
    SHOW("consumed", offset);
    SHOW("allocated", csv_get_buffer_size(&p));
    SHOW("fields", r->fields);
    SHOW("rows", r->rows);
    TEXT("status", csv_strerror(error));
    csv_free(&p);
    require(csv_get_buffer_size(&p) == 0);
}

static void roundtrip(size_t n, unsigned char quote, size_t chunk) {
    unsigned char input[257], data[520], prefix[9];
    for (size_t i = 0; i < n; i++)
        input[i] = i % 5 == 0 ? quote : i % 7 == 0 ? 0 : (unsigned char)rnd();
    int standard = quote == CSV_QUOTE;
    size_t len = standard ? csv_write(data, sizeof data, input, n)
                          : csv_write2(data, sizeof data, input, n, quote);
    require(len >= n + 2 && len <= sizeof data);
    require(csv_write2(prefix, sizeof prefix, input, n, quote) == len);
    require(memcmp(prefix, data, len < sizeof prefix ? len : sizeof prefix) == 0);
    char *out = NULL;
    size_t size = 0;
    FILE *f = open_memstream(&out, &size);
    require(f != NULL);
    require((standard ? csv_fwrite(f, input, n) : csv_fwrite2(f, input, n, quote)) == 0);
    require(fclose(f) == 0 && size == len && memcmp(out, data, len) == 0);
    BYTES("encoded", data, len);
    free(out);
    struct result r = {input, n, 0, 0};
    parse(data, len, chunk, quote, 0, 0, &r);
    require(r.fields == 1 && r.rows == 1);
}

static void workload(void) {
    const size_t sizes[] = {0, 1, 7, 8, 12, 13, 14, 63, 128, 257};
    for (size_t i = 0; i < sizeof sizes / sizeof *sizes; i++) {
        roundtrip(sizes[i], CSV_QUOTE, i + 1);
        roundtrip(sizes[i], 39, i + 2);
    }
    const char plain[] = " a ,,\"b,c\"\r\n\"line\nbreak\",\"\",end\nlast";
    const char custom[] = "~key~|~'a|b'~!!'a''b'||~c~!";
    for (size_t chunk = 1; chunk <= 64; chunk *= 4) {
        struct result r = {0}, s = {0};
        parse(plain, sizeof plain - 1, chunk, CSV_QUOTE, 0, 0, &r);
        require(r.fields == 7 && r.rows == 3);
        parse(custom, sizeof custom - 1, chunk, 39, 1, 0, &s);
        require(s.fields == 5 && s.rows == 3);
    }
    parse("\"open", 5, 2, CSV_QUOTE, 0, CSV_EPARSE, &(struct result){0});
    parse("a\"b", 3, 1, CSV_QUOTE, 0, CSV_EPARSE, &(struct result){0});
    char big[96];
    memset(big, 'x', sizeof big);
    parse(big, sizeof big, 5, CSV_QUOTE, 0, CSV_ENOMEM, &(struct result){0});
}
