/* What GHOST documents: fixed-width types, 128-bit integers and terminal
   trap effects. Names that begin with __ have no stated meaning and stay
   undefined, as in docs/LLIR_SPECIFICATION.md. */
#include <signal.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
typedef unsigned __int128 uint128_t; typedef __int128 int128_t; typedef unsigned __int128 vector_t; typedef uint64_t flags_t;
static inline _Noreturn void ghost_trap(void) { __builtin_trap(); }
static inline uint64_t raise_divide_error(void) { raise(SIGFPE); return 0; }
