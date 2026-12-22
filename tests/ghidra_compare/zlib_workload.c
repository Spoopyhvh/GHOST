#include "harness.h"
#include <fcntl.h>
#include "zlib.h"
extern int inflate_table(int, unsigned short *, unsigned, void **, unsigned *, unsigned short *);
static unsigned char in[70000], out[200000], back[200000];
static size_t made;
static unsigned pull(void *d, unsigned char **p) { size_t *at = d, n = made - *at > 777 ? 777 : made - *at; *p = out + *at; *at += n; return (unsigned)n; }
static int push(void *d, unsigned char *p, unsigned n) { size_t *at = d; memcpy(back + *at, p, n); *at += n; return 0; }
static void fill(int kind, size_t n) {
  for (size_t i = 0; i < n; i++) in[i] = kind == 0 ? (unsigned char)rnd() : kind == 1 ? "the quick brown fox jumps over "[(i + i / 97) % 31] : kind == 2 ? (unsigned char)(rnd() % 3) : (unsigned char)(i / 300);
}
static void stream(int level, int bits, int mem, int strategy, size_t n, int chunk) {
  z_stream s = {0}, d = {0};
  int r = deflateInit2(&s, level, Z_DEFLATED, bits, mem, strategy);
  SHOW("init", r);
  if (r) return;
  gz_header h = {0}, g = {0}; unsigned char name[32], comment[32], extra[32];
  if (bits > 15) { h.name = (Bytef *)"name"; h.comment = (Bytef *)"note"; h.extra = (Bytef *)"extra"; h.extra_len = 5; h.hcrc = 1; h.time = 77; SHOW("header", deflateSetHeader(&s, &h)); }
  SHOW("bound", deflateBound(&s, n));
  s.next_in = in; s.next_out = out; size_t given = 0; int turn = 0;
  do {
    size_t k = n - given < (size_t)chunk ? n - given : (size_t)chunk; s.avail_in = (uInt)k; given += k;
    do {
      s.avail_out = 501; r = deflate(&s, given == n ? Z_FINISH : turn++ % 5 == 4 ? Z_FULL_FLUSH : turn % 5 == 2 ? Z_SYNC_FLUSH : turn % 7 == 3 ? Z_PARTIAL_FLUSH : turn % 11 == 5 ? Z_BLOCK : Z_NO_FLUSH);
    } while (r == Z_OK && s.avail_out == 0);
  } while (r == Z_OK);
  made = s.total_out;
  SHOW("deflate", r); BYTES("packed", out, made); SHOW("check", s.adler);
  unsigned pending; int spare; SHOW("pending", deflatePending(&s, &pending, &spare));
  SHOW("end", deflateEnd(&s));
  SHOW("iinit", inflateInit2(&d, bits > 15 ? bits + 16 : bits));
  if (bits > 15) { g.name = name; g.name_max = 32; g.comment = comment; g.comm_max = 32; g.extra = extra; g.extra_max = 32; SHOW("getheader", inflateGetHeader(&d, &g)); }
  d.next_in = out; d.next_out = back; given = 0;
  do {
    size_t k = made - given < (size_t)chunk ? made - given : (size_t)chunk; d.avail_in = (uInt)k; given += k;
    do { d.avail_out = 433; r = inflate(&d, turn++ % 3 ? Z_NO_FLUSH : Z_SYNC_FLUSH); } while (r == Z_OK && d.avail_out == 0);
  } while (r == Z_OK && given < made);
  SHOW("inflate", r); BYTES("unpacked", back, d.total_out); SHOW("same", memcmp(in, back, n)); SHOW("mark", inflateMark(&d));
  if (bits > 15) { TEXT("name", name); TEXT("comment", comment); SHOW("time", g.time); SHOW("done", g.done); }
  unsigned len = 0; SHOW("dict", inflateGetDictionary(&d, back, &len)); BYTES("window", back, len);
  SHOW("codes", inflateCodesUsed(&d) < 5000); SHOW("iend", inflateEnd(&d));
}
static void workload(void) {
  TEXT("version", zlibVersion()); SHOW("flags", zlibCompileFlags());
  for (int e = 2; e >= -6; e--) TEXT("error", zError(e));
  fill(0, sizeof in);
  size_t sizes[] = {0, 1, 5, 15, 16, 17, 64, 1000, 5552, 5553, 11200, 69000};
  uLong a = adler32(0, 0, 0), c = crc32(0, 0, 0);
  for (int i = 0; i < 12; i++) for (int k = 0; k < 9; k++) {
    a = adler32(a, in + k, (uInt)sizes[i]); c = crc32(c, in + k, (uInt)sizes[i]); SHOW("adler", a); SHOW("crc", c);
    a = adler32_z(a, in, sizes[i]); c = crc32_z(c, in, sizes[i]);
    SHOW("combine", adler32_combine(a, c & 0xffff, (z_off_t)sizes[i])); SHOW("ccombine", crc32_combine(a, c, (z_off_t)sizes[i]));
    SHOW("op", crc32_combine_op(c, a, crc32_combine_gen((z_off_t)sizes[i])));
  }
  BYTES("table", get_crc_table(), 1024);
  for (int kind = 0; kind < 4; kind++) for (int i = 0; i < 12; i++) {
    fill(kind, sizes[i]);
    uLongf n = sizeof out, m = sizeof back; uLong used;
    SHOW("cbound", compressBound(sizes[i]));
    SHOW("compress", i % 2 ? compress(out, &n, in, sizes[i]) : compress2(out, &n, in, sizes[i], i % 10)); BYTES("c", out, n); used = n;
    SHOW("uncompress", i % 3 ? uncompress(back, &m, out, n) : uncompress2(back, &m, out, &used)); BYTES("u", back, m); SHOW("used", used);
    m = sizes[i] / 2; SHOW("short", uncompress(back, &m, out, n));
    if (n > 9) { out[n / 2] ^= 0x55; m = sizeof back; SHOW("damaged", uncompress(back, &m, out, n)); }
  }
  for (int level = -1; level < 10; level++) { fill(1 + level % 3, 30000); stream(level, 15, 8, Z_DEFAULT_STRATEGY, 30000, 4001); }
  for (int s = 0; s < 5; s++) { fill(s % 4, 20000); stream(6, s % 2 ? -15 : 31, 9 - s, s, 20000, 1500); stream(3, 9 + s, 1 + s, s, 9000, 333); }
  z_stream s = {0}, t = {0}, d = {0}, e = {0};
  fill(1, 20000); SHOW("init", deflateInit(&s, 9)); SHOW("setdict", deflateSetDictionary(&s, in + 100, 3000));
  SHOW("tune", deflateTune(&s, 8, 16, 32, 64)); s.next_in = in; s.avail_in = 9000; s.next_out = out; s.avail_out = sizeof out;
  SHOW("deflate", deflate(&s, Z_NO_FLUSH)); SHOW("copy", deflateCopy(&t, &s)); SHOW("params", deflateParams(&s, 1, Z_FILTERED)); SHOW("params", deflateParams(&t, 0, Z_RLE));
  uInt gl = 0; SHOW("getdict", deflateGetDictionary(&s, back, &gl)); BYTES("window", back, gl);
  s.avail_in = 9000; SHOW("finish", deflate(&s, Z_FINISH)); made = s.total_out; BYTES("c", out, made); SHOW("end", deflateEnd(&s));
  SHOW("tfinish", deflate(&t, Z_FINISH)); SHOW("tout", t.total_out); SHOW("reset", deflateReset(&t)); SHOW("keep", deflateResetKeep(&t)); SHOW("end", deflateEnd(&t));
  SHOW("iinit", inflateInit(&d)); d.next_in = out; d.avail_in = (uInt)made; d.next_out = back; d.avail_out = sizeof back;
  SHOW("need", inflate(&d, Z_NO_FLUSH)); SHOW("id", d.adler); SHOW("wrong", inflateSetDictionary(&d, in, 10)); SHOW("setdict", inflateSetDictionary(&d, in + 100, 3000));
  d.avail_out = 5000; SHOW("part", inflate(&d, Z_BLOCK)); d.avail_out = 5000; SHOW("part", inflate(&d, Z_NO_FLUSH)); SHOW("copy", inflateCopy(&e, &d)); d.avail_out = 90000; SHOW("rest", inflate(&d, Z_FINISH)); BYTES("u", back, d.total_out);
  SHOW("reset", inflateReset(&d)); SHOW("reset2", inflateReset2(&d, -15)); SHOW("prime", inflatePrime(&d, 3, 5)); SHOW("under", inflateUndermine(&d, 1)); SHOW("valid", inflateValidate(&d, 0));
  out[3000] ^= 0xff; d.next_in = out + 20; d.avail_in = 5000; SHOW("sync", inflateSync(&d)); SHOW("point", inflateSyncPoint(&d)); SHOW("end", inflateEnd(&d)); SHOW("end", inflateEnd(&e));
  z_stream p = {0}; SHOW("raw", deflateInit2(&p, 6, 8, -15, 8, 0)); fill(2, 40000); p.next_in = in; p.avail_in = 40000; p.next_out = out; p.avail_out = sizeof out;
  SHOW("dprime", deflatePrime(&p, 0, 0)); SHOW("deflate", deflate(&p, Z_FINISH)); made = p.total_out; deflateEnd(&p);
  static unsigned char window[32768]; z_stream b = {0}; size_t from = 0, to = 0; SHOW("binit", inflateBackInit(&b, 15, window)); SHOW("back", inflateBack(&b, pull, &from, push, &to)); BYTES("u", back, to); SHOW("bend", inflateBackEnd(&b));
  char path[] = "/tmp/compare-XXXXXX"; int fd = mkstemp(path); close(fd);
  gzFile f = gzopen(path, "wb7"); SHOW("buffer", gzbuffer(f, 4096)); fill(1, 60000); SHOW("write", gzwrite(f, in, 50000)); SHOW("puts", gzputs(f, "line one\nline two\n")); SHOW("putc", gzputc(f, 'x'));
  SHOW("printf", gzprintf(f, "%d %s\n", 42, "words")); SHOW("params", gzsetparams(f, 2, Z_FIXED)); SHOW("fwrite", gzfwrite(in, 7, 300, f)); SHOW("flush", gzflush(f, Z_SYNC_FLUSH)); SHOW("seek", gzseek(f, 500, SEEK_CUR)); SHOW("tell", gztell(f)); SHOW("close", gzclose(f));
  f = gzopen(path, "rb"); SHOW("direct", gzdirect(f)); SHOW("read", gzread(f, back, 50000)); BYTES("r", back, 50000); char line[64]; TEXT("gets", gzgets(f, line, 64)); SHOW("getc", gzgetc(f)); SHOW("unget", gzungetc('Q', f)); SHOW("getc", (gzgetc)(f));
  SHOW("fread", gzfread(back, 3, 500, f)); BYTES("r", back, 1500); SHOW("seek", gzseek(f, 100, SEEK_SET)); SHOW("read", gzread(f, back, 99)); BYTES("r", back, 99); SHOW("offset", gzoffset(f)); SHOW("rewind", gzrewind(f)); SHOW("read", gzread(f, back, 150000)); SHOW("eof", gzeof(f));
  int no; TEXT("err", gzerror(f, &no)); SHOW("no", no); gzclearerr(f); SHOW("close", gzclose_r(f));
  fd = open(path, 1025); write(fd, "plain", 5); f = gzdopen(fd, "ab"); SHOW("write", gzwrite(f, "more", 4)); SHOW("close", gzclose_w(f)); f = gzopen(path, "r"); SHOW("read", gzread(f, back, 150000)); SHOW("tell", gztell(f)); gzclose(f);
  f = gzopen(path, "wT"); SHOW("write", gzwrite(f, "transparent", 11)); gzclose(f); f = gzopen(path, "r"); SHOW("read", gzread(f, back, 100)); SHOW("direct", gzdirect(f)); gzclose(f); unlink(path);
}
