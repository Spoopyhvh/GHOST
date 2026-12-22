/* What Ghidra's help gives an exact meaning: type names, and the operators
   under "Decompiler Concepts, Internal Decompiler Functions". Nothing else is
   defined. Operators such as NEON_tbl have no stated meaning and stay undefined. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <ctype.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/types.h>
#undef ABS
#undef NAN
typedef unsigned char undefined, undefined1, byte, uchar;
typedef uint16_t undefined2, word; typedef uint32_t undefined4, dword; typedef uint64_t undefined8, qword, undefined5, undefined6, undefined7;
typedef unsigned __int128 undefined16, uint16; typedef __int128 int16;
typedef unsigned long ulong; typedef long long longlong; typedef unsigned long long ulonglong; typedef signed char sbyte;
typedef uint32_t uint3; typedef int32_t int3; typedef undefined16 bytes16 __attribute__((aligned(1)));
typedef uint64_t uint5, uint6, uint7; typedef int64_t int5, int6, int7; typedef unsigned __int128 uint9, uint10, uint12; typedef void *pointer; typedef undefined8 code();
#define MASK(n) ((n) >= 16 ? ~(undefined16)0 : ((undefined16)1 << ((n) * 8)) - 1)
#define CAT(t, h, l, n) ((t)(((undefined16)(h) << ((n) * 8)) | ((undefined16)(l) & MASK(n))))
#define SIGN(v, n) ((int16)((undefined16)(v) << (128 - (n) * 8)) >> (128 - (n) * 8))
#define CARRY(a, b, n) ((((undefined16)(a) & MASK(n)) + ((undefined16)(b) & MASK(n))) > MASK(n))
#define SCARRY(a, b, n) (SIGN(a, n) + SIGN(b, n) != SIGN((undefined16)(a) + (undefined16)(b), n))
#define SBORROW(a, b, n) (SIGN(a, n) - SIGN(b, n) != SIGN((undefined16)(a) - (undefined16)(b), n))
#define CARRY1(a, b) CARRY(a, b, 1)
#define CARRY2(a, b) CARRY(a, b, 2)
#define CARRY4(a, b) CARRY(a, b, 4)
#define CARRY8(a, b) CARRY(a, b, 8)
#define SCARRY1(a, b) SCARRY(a, b, 1)
#define SCARRY2(a, b) SCARRY(a, b, 2)
#define SCARRY4(a, b) SCARRY(a, b, 4)
#define SCARRY8(a, b) SCARRY(a, b, 8)
#define SBORROW1(a, b) SBORROW(a, b, 1)
#define SBORROW2(a, b) SBORROW(a, b, 2)
#define SBORROW4(a, b) SBORROW(a, b, 4)
#define SBORROW8(a, b) SBORROW(a, b, 8)
#define ABS(x) fabs(x)
#define NAN(x) isnan(x)
#define SQRT(x) sqrt(x)
#define POPCOUNT(x) __builtin_popcountll(x)
#define LZCOUNT(x) ((x) ? __builtin_clzll(x) : 64)
