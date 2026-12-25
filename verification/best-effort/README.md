# Best-effort decompilation: records

Measured on an Apple M4 with macOS 27.2.1 and Apple clang 21.0.0. x86-64 programs ran under Rosetta.

| File | Contents |
| --- | --- |
| [Native coverage](native-coverage.md) | SIMD and tail-call development replay and independent evaluation |
| [Readable milestone 5](readable-milestone-5.md) | One totals-only comparison of readable and original best-effort bodies on four held-out libraries |
| [report-readers.md](report-readers.md) | Everything that reads a function's analysis, and what it does with a partial function |
| [adler.txt](adler.txt) | Recovered `adler32_z`, ARM64 -O1, when memory was first modeled (`1afa1d3`) |
| [adler-current.txt](adler-current.txt) | The same after multiplication and division were modeled |
| [boundary-changes.txt](boundary-changes.txt) | Every function start or end that changed between `a969368` and `1afa1d3` in 120 slices |
| [boundary-changes-current.txt](boundary-changes-current.txt) | The same comparison between `a969368` and the current engine |

## Recovered adler32_z against zlib 1.3.1

`tests/best_effort_zlib.py` compiles the printed C and runs it against the machine code it came from. All 12 builds run. The buffer ends at an unmapped page, so a read past the end crashes.

| Architecture | Level | Lines, all `modeled` | Runs | Identical crashes | Differences |
| --- | --- | ---: | ---: | ---: | ---: |
| ARM64 | -O0 | 569 | 3,072 | 12 | 0 |
| ARM64 | -O1 | 257 | 3,072 | 12 | 0 |
| ARM64 | -O2 | 257 | 3,072 | 12 | 0 |
| ARM64 | -O3 | 257 | 3,072 | 12 | 0 |
| ARM64 | -Os | 256 | 3,072 | 12 | 0 |
| ARM64 | -Oz | 221 | 3,072 | 12 | 0 |
| x86-64 | -O0 | 486 | 3,072 | 12 | 0 |
| x86-64 | -O1 | 281 | 3,072 | 12 | 0 |
| x86-64 | -O2 | 370 | 3,072 | 12 | 0 |
| x86-64 | -O3 | 371 | 3,072 | 12 | 0 |
| x86-64 | -Os | 281 | 3,072 | 12 | 0 |
| x86-64 | -Oz | 224 | 3,072 | 12 | 0 |

Lengths are 0, 1, 2, 15, 16, 17, 31, 32, 33, 5551, 5552, 5553, 11103, 11104, 11105 and 49 random ones up to 524,287. Each runs with 12 starting values, a random, an all-`0xff` and an all-zero buffer, and a null buffer. The crashes are length 1 with a null buffer: zlib reads the byte before it checks the pointer, and the recovered code does the same.

Of nine bugs seeded in the arithmetic, `tests/best_effort_arithmetic.py` catches all nine. This test was tried with five of them and catches one, `msub` adding instead of subtracting. The other four cannot change what `adler32_z` returns: the divisor is the constant 65521, no multiplied value reaches bit 63, the low half that would be overwritten is not used, and the `div` overflow check does not appear in it.

### The small functions that could not be compared

`tests/best_effort_execution.py` runs small functions the same way. It declined 18 when memory was first modeled and declines 17 now. `f_signed` (x86-64 -O0) was blocked by `imul` and now matches. The rest contain a line that is not C because GHOST does not model the instruction:

| Function | Builds | Blocking line |
| --- | --- | --- |
| `f_copyback` | ARM64 -O0 | `(x8, flags) = __subs32(x8, x9, "uxtb");` |
| `f_swap` | ARM64 -O1, -O2, -Os | `x8 = __ubfiz64(x2, 3, 4, x8);` |
| `f_bytes` | x86-64 -O0 | `rdx = __mov8(rax, rdx);` |
| `f_overlap` | x86-64 -O0 | `rcx = __mov16(rax, rcx);` |
| `f_struct` | x86-64 -O1, -O2, -Os | `flags = __add_update16(rdi, 2, rax);` |
| `f_locals` | x86-64 -O1, -O2, -Os | `flags = __xor_update16(rbp, -2, rax);` |
| `f_copyback` | x86-64 -O1 | `flags = __cmp_load8(rsi, rdx, -1, rcx);` |
| `f_copyback` | x86-64 -O2, -Os | `flags = __cmp8(rdx, rcx);` |
| `f_bytes` | x86-64 -O2 | `flags = __test8(rdx, 1);` |
| `f_swap` | x86-64 -O2 | `(r8, flags) = __neg64(r8);` |

Most are 8- and 16-bit register operations on x86-64, which keep the upper bits of the register.

These instructions are modeled now. The test declines none of its functions: 90 run and match.

## Function boundaries

120 slices of 60 system programs, 24,252 functions. Compared with `a969368`, 341 functions were added and 261 ends moved, 4 of them later. None was removed. Fully modeled functions: 167 before and after, with identical output.

Six starts that Apple lists hold only zero bytes, including `bioutil` `0x100003f84`. They stay in the list as "Listed start, no valid code". `boundary-changes.txt` shows that `bioutil` entry as removed, which was the behavior at `1afa1d3`.

In 1,200 functions the first instruction is unknown, and none of them has a modeled line. 1,189 begin with `pacibsppc`, a pointer-signing instruction that Capstone 5.0.6 does not decode, and are correct starts. Six are the empty starts above. The other five are starts Apple lists where the first word is not an instruction.

### After decoding the Armv9.5 signing forms

GHOST now decodes `pacibsppc`, `autibsppc`, `retabsppc` and the 13 related register, label and return forms itself, plus `pacm`. Encodings come from LLVM and effects from Arm's A64 reference (2026-03). These are the arm64e.x1 slices of the 58 programs above that have one:

| | Before | After |
| --- | ---: | ---: |
| Functions | 12,467 | 12,467 |
| First instruction unknown | 6,075 | 8 |
| Undecoded 4-byte words | 16,091 | 2,956 |
| Lines after a point no path passes | 616,987 | 58,033 |
| Modeled lines | 34,325 | 318,612 |
| Inferred lines | 0 | 122,756 |
| Unverified lines | 635,158 | 274,815 |
| Fully modeled functions | 122 | 122 |

Across 169 reports of all slices, no function was added, removed or resized, and all 280 fully modeled functions are identical. Of the words that are still undecoded, 2,635 are `addpt` and `subpt`.

### Checked by hand

The 5 functions that `boundary-changes.txt` shows as longer, then 20 random ones of the 255 shorter. LLVM's disassembly, Apple's list of starts and the unwind table were compared with the end GHOST reports now.

| Slice | Function | End in `a969368` | End now | Next listed start | Next unwind entry | Result |
| --- | --- | --- | --- | --- | --- | --- |
| bash:0 | `sub_10003b2ef` | 0x10003b382 | 0x10003b4d6 | 0x10003b4d6 | 0x10003b4d6 | Ends at the next start |
| zsh:0 | `_hrealloc` | 0x10003df4b | 0x10003e3c2 | 0x10003e3c2 | 0x10003e3c2 | Ends at the next start |
| bioutil:0 | `sub_100003ed3` | 0x100003f84 | 0x100003f84 | 0x100003f84 | 0x100003f84 | Ends at the next start |
| db_hotbackup:0 | `sub_10003b35a` | 0x10003b862 | 0x10003b94c | 0x10003b94c | 0x10003c19c | Ends at the next start |
| kextcache:0 | `sub_10003df57` | 0x100040997 | 0x100040f29 | 0x100042e9c | 0x100042e9c | Cut off at the 65,536-instruction limit. Requested alone it ends at `0x100042e9c`, the next start |
| locale:0 | `sub_100005b0a` | 0x100005dd6 | 0x100005d98 | 0x100005d98 | 0x100005d98 | Ends at the next start |
| zsh:0 | `_bin_print` | 0x10000ca0f | 0x10000c5f4 | 0x10000c5f4 | 0x10000d30e | Ends at the next start |
| bioutil:0 | `sub_10000ab40` | 0x10000ac17 | 0x10000abf4 | 0x10000abf4 | 0x10000ac40 | Ends at the next start |
| bash:0 | `sub_10001bfe9` | 0x10001c862 | 0x10001c840 | 0x10001c840 | 0x10001c840 | Ends at the next start |
| nfsd:0 | `sub_100007916` | 0x100008173 | 0x100007acf | 0x100007acf | 0x100007acf | Ends at the next start |
| bioutil:0 | `sub_100011656` | 0x100011a7a | 0x1000119c4 | 0x1000119c4 | 0x100011a7a | Ends at the next start |
| kextcache:0 | `sub_10003c2c9` | 0x10003c7e2 | 0x10003c340 | 0x10003c340 | 0x10003c340 | Cut off at the 65,536-instruction limit. Requested alone it ends at `0x100042e9c`, the next start |
| nfsd:0 | `sub_10000a33d` | 0x10000a422 | 0x10000a3ce | 0x10000a3ce | 0x10000a3ce | Ends at the next start |
| pico:0 | `sub_10000312d` | 0x10000436f | 0x100003924 | 0x100003924 | 0x100004208 | Ends at the next start |
| bash:0 | `sub_100038c9a` | 0x10003a84c | 0x100038fa8 | 0x100038fa8 | 0x10003ad30 | Ends at the next start |
| plutil:0 | `__swift_stdlib_malloc_size` | 0x10000f980 | 0x10000f2c0 | 0x10000f2c0 | 0x10000f2c0 | Ends at the next start |
| gzcat:0 | `_main` | 0x100001106 | 0x1000010dc | 0x1000010dc | 0x1000010dc | Ends at the next start |
| bash:0 | `sub_10002043b` | 0x100020844 | 0x1000206b8 | 0x1000206b8 | 0x100020aa0 | Ends at the next start |
| tr:0 | `sub_100001ef8` | 0x100001f31 | 0x100001f1c | 0x100001f1c | 0x100002007 | Ends at the next start |
| plutil:0 | `_$s6plutil16PlutilExpectTypeO11descriptionSSvgTm` | 0x10001db80 | 0x10001db40 | 0x10001db40 | 0x10001db40 | Ends at the next start |
| bioutil:0 | `sub_10000619c` | 0x10000657b | 0x10000656f | 0x10000656f | 0x10000656f | Ends at the next start |
| db_hotbackup:0 | `sub_1000218a3` | 0x100021a59 | 0x100021a0c | 0x100021a0c | 0x100021a59 | Ends at the next start |
| tail:0 | `sub_100000630` | 0x100000d88 | 0x1000009e8 | 0x1000009e8 | 0x100001092 | Ends at the next start |
| zsh:0 | `sub_10003bc10` | 0x10003c69a | 0x10003c5d0 | 0x10003c5d0 | 0x10003c5d0 | Ends at the next start |
| pico:0 | `sub_10002f00e` | 0x10002f55d | 0x10002f394 | 0x10002f394 | 0x100030695 | Ends at the next start |

One is wrong. The `kextcache` function is cut where the analysis reached its instruction limit, and the report says so with `instructionLimitReached`. It was also cut before, at an earlier address. An unwind entry can cover several functions, so the next one can be later than the end. It is never earlier.

`bioutil` `sub_100003ed3` was wrong at `1afa1d3`, which ended it two bytes late, and is right now.

Four of the 25 include zero padding after their last instruction. It prints as `not reached` and does not affect the code.

## Time

Medians of 5 runs. A single function is the median of 60 random ones.

| | GHOST app | bash, x86-64 |
| --- | ---: | ---: |
| Before best-effort output (`a969368`) | 2.55 s | 2.70 s |
| Always built (`1afa1d3`) | 3.94 s | 5.97 s |
| Normal analysis now | 2.57 s | 2.77 s |
| Full export, `--best-effort` | 3.95 s | 6.01 s |
| One function, `--function` | 176 ms | 96 ms |

The slowest single function took 232 ms. One that lies past the instruction limit of the bash report took 239 ms (median of 20).

Every function in bash that is within 128 blocks and 512 instructions is available on request:

| bash slice | Available | Fully modeled | Over the size limits |
| --- | ---: | ---: | ---: |
| arm64e | 1,593 | 10 | 29 |
| arm64e.x1 | 1,593 | 10 | 29 |
| x86-64 | 1,571 | 10 | 33 |
