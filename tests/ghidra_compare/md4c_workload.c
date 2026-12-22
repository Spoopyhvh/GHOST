#include "harness.h"
#include "src/md4c-html.h"
struct out { size_t n; uint64_t h; char start[1500]; };
static void take(const MD_CHAR *p, MD_SIZE n, void *u) {
  struct out *o = u;
  for (MD_SIZE i = 0; i < n; i++, o->n++) {
    o->h = (o->h ^ (unsigned char)p[i]) * 1099511628211ull;
    if (o->n < sizeof o->start - 1) o->start[o->n] = p[i];
  }
}
static void render(const char *s, size_t n, unsigned flags, unsigned html) {
  static struct out o;
  memset(&o, 0, sizeof o);
  int r = md_html(s, (MD_SIZE)n, take, &o, flags, html);
  SHOW("md_html", r); SHOW("bytes", o.n); SHOW("hash", o.h); BYTES("start", o.start, sizeof o.start);
}
static const char *const docs[] = {
  "", "plain\n", "# One\n\nTwo\n===\n\nThree\n---\n\n###### Six ######\n", "* a\n* b\n  * c\n\n    d\n* e\n\n1. x\n2) y\n10. z\n",
  "> quote\n> > nested\nlazy\n\n---\n***\n", "    code\n    more\n\n```c\nint x;\n```\n~~~\ntilde\n~~~\n",
  "*em* **strong** ***both*** _a_ __b__ `code` `` a`b `` ~~gone~~ ~one~\n", "[t](http://a.b \"T\") ![i](x.png) [r][ref] [ref] <http://z.y> <me@x.org>\n\n[ref]: /url 'title'\n",
  "&amp; &copy; &#65; &#x42; &nosuch; \\* \\_ \\\\ \\\n", "| a | b |\n|---|:-:|\n| 1 | `x|y` |\n| 3 |\n", "- [ ] todo\n- [x] done\n",
  "http://www.example.com/a?b=c www.x.org, me.too@host.example.\n", "$x^2$ and $$y$$ [[wiki|label]] [[page]]\n",
  "<div>\nraw *not*\n</div>\n\na <b>inline</b> <!-- c --> <?p?> <![CDATA[x]]>\n", "line  \nbreak\\\nend\ttab\n", "\xef\xbb\xbf" "caf\xc3\xa9 \xce\xa9 \xe2\x82\xac \xf0\x9f\x98\x80 \xff\n",
  "[a]: <u> (t)\n[A\nB]: /two\n\n[a] [a b] [a][] [x](<y z>) [n](a(b)c)\n", "***a** b* **a*b* c** _a__b_ a*b*c\n", "* a\n\n  > b\n  > ```\n  > c\n\n\n* d\n\t* e\n"};
static void workload(void) {
  static const unsigned flags[] = {0, 0x0004 | 0x0008 | 0x0400 | 0x0100 | 0x0200 | 0x0800, 0x1000 | 0x2000 | 0x4000, 0x8000 | 0x0001 | 0x0002, 0x0010 | 0x0020 | 0x0040, 0xffff};
  for (size_t d = 0; d < sizeof docs / sizeof *docs; d++)
    for (size_t f = 0; f < sizeof flags / sizeof *flags; f++) render(docs[d], strlen(docs[d]), flags[f], f % 2 ? 8 | 4 : f == 2 ? 2 : 0);
  static char big[20000];
  static const char parts[] = "*_`[]()<>#-+=|~$&;:!\\\n\n\n   \tab1.w@/\"'";
  for (int round = 0; round < 30; round++) {
    size_t n = 50 + rnd() % (round < 25 ? 900 : sizeof big - 100);
    for (size_t i = 0; i < n; i++) big[i] = parts[rnd() % (sizeof parts - 1)];
    render(big, n, flags[round % 6], round % 4 * 4);
  }
}
