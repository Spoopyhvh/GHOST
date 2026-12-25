# ARM64 outlined helpers in the LZ4 1.10.0 replay

All 26 failed ARM64 `-O2` replacements from the frozen run are compiler-outlined pieces of larger functions. Each entry below gives a caller or tail branch in the stripped image. Debug symbols helped identify the group after scoring. No symbol name selects a replay path or excludes a result.

## Six fixes in the replay adapter

- **Tail input** covers three helpers that forward values from x21, x22 or x23. The old adapter initialized those inputs to a placeholder. The new entry shim copies the live values before the C prologue.
- **Leaf registers** covers three straight-line helpers that use registers beyond the standard arguments and integer return. A separate entry shim passes their live inputs and restores the emitted outputs. The adapter checks each decoded destination against assignments at the same address. A wrong secondary result still fails the caller check. All six helpers matched on eight runs each.

## Twenty remaining failures

Fifteen replacements lack effects in the engine output. A more general calling convention alone cannot supply those effects.

- **No effect emitted** covers eight helpers whose executable statements reduce to returning x0. Six have a modeled scalar result. The caller also needs register or condition-code changes. The scalar label does not cover the full helper contract.
- **Flags** covers two helpers with memory effects whose final comparisons are absent. Their callers immediately test the missing flags.
- **Missing writes** covers five helpers with some of the necessary calculations. The missing effects include w15 at `0x100003f24`, x2 through x4 at `0x100003f94`, the final x8 update at `0x100003ffc` and `0x100004300`, and x12 and w13 at `0x10000438c`. A diagnostic that supplied live registers and the caller frame still failed all three runs of each body.

Five failures involve the replay boundary.

- **Epilogue** covers four helpers whose stack adjustment or restored registers must reach the caller. An ordinary C replacement returns on its own frame.
- **Caller frame** writes through the original stack and frame pointers. A local diagnostic with the live caller frame matched three times. Standard replay deliberately retains its private stack, so this remains a failure.

| Entry | Caller | Scalar status | Group | Evidence at the boundary |
|---|---|---|---|---|
| `0x100003e44` | `0x100007dc8` | partial | No effect emitted | Compares x8 with x3. The caller branches on HI immediately after the call. |
| `0x100003e74` | `0x100004948` | modeled | No effect emitted | Decrements x8, x9 and x10. The caller compares the changed x10 with a stack value. |
| `0x100003e84` | `0x100005820` | partial | Tail input | Uses x21 to form the length passed in x2 to a tail call. |
| `0x100003ed4` | `0x10000bb44` | partial | Leaf registers | Indexes two lookup tables with x14 and derives a new x1. |
| `0x100003f24` | `0x100009134` | partial | Missing writes | Reads x10 and writes through the caller's frame pointer at x29 minus 136 and 120 bytes. |
| `0x100003f94` | `0x100007bb0` | partial | Missing writes | Puts the caller's stack pointer in x0 and moves x0 through x3 into x1 through x4 before another call. |
| `0x100003fac` | `0x100005878` | partial | Flags | Stores w9 and compares x8 with 255. The caller immediately branches on LO. |
| `0x100003fb8` | `0x100004940` | partial | Flags | Loads through x10 and compares w11 with w12. The caller immediately branches on NE. |
| `0x100003fc4` | `0x100005a48` | partial | Epilogue | A branch enters an epilogue that restores x19 through x28 and advances sp by 208 bytes. |
| `0x100003fe0` | `0x100005818` | modeled | No effect emitted | Computes x19 from x8 and sets w8. The caller divides x19 by x8. |
| `0x100003ffc` | `0x10000b840` | partial | Missing writes | Uses x9 and x10 to compute x22 and x8 alongside the memory copy. |
| `0x100004024` | `0x100007da0` | partial | Caller frame | Uses x29 to access caller locals and stores x22 and x27 to the caller's stack. |
| `0x1000040f4` | `0x10000b180` | partial | Epilogue | A branch enters an epilogue restoring x19 through x26 and advancing sp by 80 bytes. |
| `0x100004168` | `0x100004938` | partial | Leaf registers | Uses x22 and x8 to load w11, which the next helper compares. |
| `0x1000041ec` | `0x100007bc0` | partial | Epilogue | A branch enters an epilogue restoring x28 and x27 and advancing sp by 32 bytes. |
| `0x100004220` | `0x100005970` | partial | Tail input | Forwards x23 in x2 to a tail call. |
| `0x100004228` | `0x100005944` | modeled | No effect emitted | Computes x8 from x20 and x19, leaving x0 untouched. |
| `0x100004234` | `0x10000b870` | partial | No effect emitted | Sets w9 and w8 from comparisons. The caller tests both with TBNZ. |
| `0x100004264` | `0x10000b820` | partial | Leaf registers | Copies 16 bytes from x8 to x22 and derives x21 and w14 from x8 and x15. |
| `0x100004294` | `0x10000b988` | modeled | No effect emitted | Selects x2 and compares x8 with x0. The caller branches on LS and checks x2. |
| `0x1000042d0` | `0x1000058cc` | partial | Tail input | Forwards x22 in x2 to a tail call. |
| `0x100004300` | `0x100007dec` | partial | Missing writes | Loads at sp plus 100 bytes and combines that value with x1 and x23 to produce x8. |
| `0x10000434c` | `0x10000aa84` | modeled | No effect emitted | Sets x19, x9, x11 and x10. The caller immediately subtracts 16 from x9. |
| `0x100004380` | `0x100007bb8` | partial | Epilogue | Advances sp by 16,416 bytes. The caller restores x29 and x30 using the new sp. |
| `0x10000438c` | `0x10000b43c` | partial | Missing writes | Loads x21 at sp plus 8 bytes. The caller moves it to x14 and loads a byte. |
| `0x1000043a0` | `0x10000b89c` | modeled | No effect emitted | Sets x10 and compares x9 with x25. The caller selects x10 or x0 on HI. |
