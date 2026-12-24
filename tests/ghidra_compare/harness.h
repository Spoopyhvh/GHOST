/* Loaded into the analysed program before main. Runs one workload and prints
   what the library returned, so that two runs can be compared. */
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <dlfcn.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>
static void workload(void);
static uint64_t seed = 0x9e3779b97f4a7c15ull;
static uint64_t rnd(void) { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; return seed; }
static uint64_t hash(const void *p, size_t n) {
  uint64_t h = 1469598103934665603ull;
  for (size_t i = 0; i < n; i++) h = (h ^ ((const unsigned char *)p)[i]) * 1099511628211ull;
  return h;
}
#define SHOW(name, value) (printf("%d %s %lld\n", __LINE__, name, (long long)(value)), fflush(stdout))
#define BYTES(name, p, n) (printf("%d %s %lld %llx\n", __LINE__, name, (long long)(n), (long long)hash(p, n)), fflush(stdout))
#define TEXT(name, p) (printf("%d %s %s\n", __LINE__, name, (p) ? (const char *)(p) : "(null)"), fflush(stdout))
/* Stand-ins that a working comparison must notice. */
static uint64_t wrong_one(void) { return 0x5a5a; }
static uint64_t wrong_zero(void) { return 0; }
static void stopped(int n) { char t[] = "stopped by signal  \n"; t[17] = '0' + n / 10; t[18] = '0' + n % 10; write(1, t, sizeof t - 1); _exit(3); }
__attribute__((constructor)) static void start(void) {
  const char *slot = getenv("COMPARE_SLOT"), *use = getenv("COMPARE_USE");
  uint64_t *count = 0;
  for (uint32_t i = 0; i < _dyld_image_count(); i++)
    if (_dyld_get_image_header(i)->filetype == MH_EXECUTE && _dyld_get_image_vmaddr_slide(i)) { puts("moved"); _exit(4); }
  for (int s = 1; s < 32; s++) if (s == SIGSEGV || s == SIGBUS || s == SIGILL || s == SIGFPE || s == SIGTRAP || s == SIGABRT) signal(s, stopped);
  if (slot && use) {
    void *target = 0;
    if (!strcmp(use, "one")) target = (void *)wrong_one;
    else if (!strcmp(use, "zero")) target = (void *)wrong_zero;
    else {
      void *image = dlopen(use, RTLD_NOW);
      if (!image) { fprintf(stderr, "%s\n", dlerror()); _exit(5); }
      target = dlsym(image, "recovered_entry"); count = dlsym(image, "recovered_calls");
    }
    *(void *volatile *)strtoull(slot, 0, 0) = target;
  }
  workload();
  if (count) dprintf(2, "calls %llu\n", (long long)*count);
  fflush(stdout); _exit(0);
}
