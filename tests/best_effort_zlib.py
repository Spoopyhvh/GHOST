"""Recovered adler32_z from zlib 1.3.1, recompiled and run against the original.

Both get the same buffer, which ends at an unmapped page. The return value, or
the fact that the call crashes, must match. A build whose body is not complete C
is reported with the first line that blocks it.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
ZLIB = ROOT / "tests/corpus/zlib-1.3.1"
LEVELS = ("O0", "O1", "O2", "O3", "Os", "Oz")
ARGUMENTS = {"arm64": ("x0", "x1", "x2", "sp"), "x86_64": ("rdi", "rsi", "rdx", "rsp")}
# Builds that cannot run, with the reason. An unexpected one fails the test.
BLOCKED = {}

DRIVER = r"""
#include <stdint.h>
#include <stdio.h>
#include <setjmp.h>
#include <signal.h>
#include <sys/mman.h>
#include <unistd.h>
typedef unsigned __int128 uint128_t; typedef __int128 int128_t;
static sigjmp_buf out;
static void crash(int n) { siglongjmp(out, n); }
static _Noreturn void raise_divide_error(void) { siglongjmp(out, SIGFPE); }
extern uint64_t adler32_z(uint64_t, const unsigned char *, uint64_t);
_Alignas(16) static unsigned char stack[8192];
static uint64_t recovered(uint64_t a, uint64_t b, uint64_t c, uint64_t top) {
BODY
}
static uint64_t state = 0x9e3779b97f4a7c15ull;
static uint64_t next(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state; }
static long runs, crashes;
static int one(uint64_t adler, const unsigned char *buffer, uint64_t length) {
  volatile uint64_t x = 0, y = 0; volatile int p = 0, q = 0;
  int n = sigsetjmp(out, 1);
  if (n) p = n; else x = adler32_z(adler, buffer, length);
  for (size_t i = 0; i < sizeof stack; i++) stack[i] = (unsigned char)next();
  n = sigsetjmp(out, 1);
  if (n) q = n; else y = recovered(adler, (uint64_t)buffer, length, (uint64_t)(stack + sizeof stack - 1024));
  runs++; crashes += p != 0;
  if (p == q && x == y) return 0;
  printf("MISMATCH adler %llx length %llu null %d: original %llx signal %d, recovered %llx signal %d\n", (long long)adler,
         (long long)length, !buffer, (long long)x, p, (long long)y, q);
  return 1;
}
int main(void) {
  enum { room = 1 << 19 };
  const long page = sysconf(_SC_PAGESIZE);
  unsigned char *map = mmap(0, room + page, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0), *end = map + room;
  if (map == MAP_FAILED || mprotect(end, page, PROT_NONE)) return 2;
  signal(SIGSEGV, crash); signal(SIGBUS, crash);
  uint64_t lengths[64] = {0, 1, 2, 15, 16, 17, 31, 32, 33, 5551, 5552, 5553, 11103, 11104, 11105};
  for (int i = 15; i < 64; i++) lengths[i] = i < 40 ? 5554 + next() % (room - 5554) : next() % 5554;
  uint64_t starts[12] = {0, 1, 65520, 65521, 0xfff0fff0, 0xffffffff, 0x80000000, 0xffffffffffffffff};
  for (int i = 8; i < 12; i++) starts[i] = i % 2 ? next() : (uint32_t)next();
  for (int fill = 0; fill < 3; fill++) {
    for (size_t i = 0; i < room; i++) map[i] = fill == 0 ? (unsigned char)next() : fill == 1 ? 0xff : 0;
    for (int i = 0; i < 64; i++)
      for (int k = 0; k < 12; k++) {
        if (one(starts[k], end - lengths[i], lengths[i])) return 1;
        if (fill == 0 && one(starts[k], 0, lengths[i])) return 1; /* null buffer */
      }
  }
  printf("%ld %ld\n", runs, crashes);
  return 0;
}
"""


def run(*args):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=100)


def body(function, arch):
    """The printed C, or the lines that are not C."""
    known, code, blocking = dict(zip(ARGUMENTS[arch], ("a", "b", "c", "top"))), [], []
    lines = function["semantic"]["lines"] if function["semantic"]["status"] == "modeled" else function["semantic"]["bestEffort"].get("lines")
    if lines is None:
        return None, [function["semantic"]["bestEffort"]["reason"]], {}
    labels = {}
    for line in lines:
        if line["ir"] == "unreached":
            continue
        if line["ir"] != "variable" and "confidence" in line:
            labels[line["confidence"]] = labels.get(line["confidence"], 0) + 1
        text = re.sub(r"/\*.*?\*/", "", line["text"]).strip()
        if "__" in text or text.startswith(("vector_t", "flags_t")) or line["ir"].startswith("unknown"):
            blocking.append(f"{line['address']}: {line['text'].strip()}")
        text = re.sub(r"\bin_(\w+)", lambda m: known.get(m[1], "0xbad0bad0bad0bad0ull"), text)
        code.append(text + ";" if re.fullmatch(r"block_\d+:", text) else text)
    return "\n".join(code), [b for b in blocking if not re.search(r": (vector|flags)_t ", b)] or blocking, labels


def main():
    results = []
    with tempfile.TemporaryDirectory(prefix="ghost-zlib-") as folder:
        tmp = Path(folder)
        for arch in ARGUMENTS:
            for level in LEVELS:
                obj, driver, exe = (tmp / f"{arch}-{level}{end}" for end in (".o", ".c", ""))
                made = run("clang", "-arch", arch, "-" + level, "-I", ZLIB, "-c", ZLIB / "adler32.c", "-o", obj)
                assert made.returncode == 0, made.stderr
                found = {f["name"]: f for f in json.loads(run(CLI, obj, "--best-effort").stdout)["functions"]}["_adler32_z"]
                code, blocking, labels = body(found, arch)
                row = {"arch": arch, "level": level, "status": found["semantic"]["status"], "labels": labels}
                results.append(row)
                if blocking:
                    row["blocked"] = blocking[0]
                    row["blocking"] = len(blocking)
                    continue
                driver.write_text(DRIVER.replace("BODY", code))
                made = run("clang", "-arch", arch, "-O1", "-w", driver, obj, "-o", exe)
                assert made.returncode == 0, (arch, level, made.stderr[:2000])
                done = run(exe)
                assert done.returncode == 0, (arch, level, done.returncode, done.stdout, done.stderr[-500:])
                row["runs"], row["crashes"] = map(int, done.stdout.split())
    for r in results:
        if "--verbose" in sys.argv:
            print(json.dumps(r))
    blocked = {(r["arch"], r["level"]): r["blocked"] for r in results if "blocked" in r}
    assert set(blocked) == set(BLOCKED), blocked
    good = [r for r in results if "runs" in r]
    print(f"PASS recovered adler32_z against zlib: {len(good)} of {len(results)} builds, {sum(r['runs'] for r in good)} runs, "
          f"{sum(r['crashes'] for r in good)} identical crashes")


if __name__ == "__main__":
    main()
