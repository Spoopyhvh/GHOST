# ARM64 outlined helpers in the LZ4 1.10.0 replay

All 26 failed ARM64 `-O2` replacements in the frozen run are compiler-outlined pieces of other functions. The table records one caller or tail branch per entry from the stripped program. Addresses are virtual addresses. The last column gives concrete state that an ordinary integer C replacement can lose. It lists examples, not every dependency.

The six entries marked modeled illustrate a limitation of that label. A translation can model the declared integer return while omitting other effects required by a caller that uses a private convention. The other 20 are partial. The harness supplies only ordinary argument registers and a private frame, and cannot reproduce arbitrary caller register changes, flags or stack adjustments. The compiler-generated names helped identify these cases with the debug build after scoring. No case is excluded or reclassified based on a name.

| Entry | Caller | Status | Evidence at the boundary |
|---|---|---|---|
| `0x100003e44` | `0x100007dc8` | partial | Compares x8 with x3. The caller branches on HI immediately after the call. |
| `0x100003e74` | `0x100004948` | modeled | Decrements x8, x9 and x10. The caller compares the changed x10 with a stack value. |
| `0x100003e84` | `0x100005820` | partial | Uses x21 to form the length passed in x2 to a tail call. |
| `0x100003ed4` | `0x10000bb44` | partial | Indexes two lookup tables with x14 and derives a new x1. |
| `0x100003f24` | `0x100009134` | partial | Reads x10 and writes through the caller's frame pointer at x29 minus 136 and 120 bytes. |
| `0x100003f94` | `0x100007bb0` | partial | Puts the caller's stack pointer in x0 and moves x0 through x3 into x1 through x4 before another call. |
| `0x100003fac` | `0x100005878` | partial | Stores w9 and compares x8 with 255. The caller immediately branches on LO. |
| `0x100003fb8` | `0x100004940` | partial | Loads through x10 and compares w11 with w12. The caller immediately branches on NE. |
| `0x100003fc4` | `0x100005a48` | partial | A branch enters an epilogue that restores x19 through x28 and advances sp by 208 bytes. |
| `0x100003fe0` | `0x100005818` | modeled | Computes x19 from x8 and sets w8. The caller divides x19 by x8. |
| `0x100003ffc` | `0x10000b840` | partial | Uses x9 and x10 to compute x22 and x8 alongside the memory copy. |
| `0x100004024` | `0x100007da0` | partial | Uses x29 to access caller locals and stores x22 and x27 to the caller's stack. |
| `0x1000040f4` | `0x10000b180` | partial | A branch enters an epilogue restoring x19 through x26 and advancing sp by 80 bytes. |
| `0x100004168` | `0x100004938` | partial | Uses x22 and x8 to load w11, which the next helper compares. |
| `0x1000041ec` | `0x100007bc0` | partial | A branch enters an epilogue restoring x28 and x27 and advancing sp by 32 bytes. |
| `0x100004220` | `0x100005970` | partial | Forwards x23 in x2 to a tail call. |
| `0x100004228` | `0x100005944` | modeled | Computes x8 from x20 and x19, leaving x0 untouched. |
| `0x100004234` | `0x10000b870` | partial | Sets w9 and w8 from comparisons. The caller tests both with TBNZ. |
| `0x100004264` | `0x10000b820` | partial | Copies 16 bytes from x8 to x22 and derives x21 and w14 from x8 and x15. |
| `0x100004294` | `0x10000b988` | modeled | Selects x2 and compares x8 with x0. The caller branches on LS and checks x2. |
| `0x1000042d0` | `0x1000058cc` | partial | Forwards x22 in x2 to a tail call. |
| `0x100004300` | `0x100007dec` | partial | Loads at sp plus 100 bytes and combines that value with x1 and x23 to produce x8. |
| `0x10000434c` | `0x10000aa84` | modeled | Sets x19, x9, x11 and x10. The caller immediately subtracts 16 from x9. |
| `0x100004380` | `0x100007bb8` | partial | Advances sp by 16,416 bytes. The caller restores x29 and x30 using the new sp. |
| `0x10000438c` | `0x10000b43c` | partial | Loads x21 at sp plus 8 bytes. The caller moves it to x14 and loads a byte. |
| `0x1000043a0` | `0x10000b89c` | modeled | Sets x10 and compares x9 with x25. The caller selects x10 or x0 on HI. |

A stronger replay would need to capture the observed live inputs and outputs at each call boundary, including NZCV and caller-owned stack locations. Each replacement remains a failure until it passes the workload.
