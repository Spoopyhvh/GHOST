## Function starts

Stripped program as shipped, then the same program linked without its table of function starts.

| program | starts | GHOST found/missed/extra | Ghidra | GHOST, no table | Ghidra, no table |
|---|---:|---:|---:|---:|---:|
| **all** | 1004 | 1004 / 0 / 5 | 1004 / 0 / 0 | 822 / 182 / 0 | 863 / 141 / 0 |

## Bodies

Complete: a body is printed and contains no operation that the tool leaves without a stated meaning.

| program | functions | GHOST body | Ghidra body | GHOST complete | Ghidra complete |
|---|---:|---:|---:|---:|---:|
| **all** | 996 | 959 | 996 | 751 | 954 |

## Recompiled and run

Only functions whose replacement by a wrong one changes the workload's output.

| program | tested | GHOST compiles | Ghidra compiles | GHOST matches | Ghidra matches | only GHOST | only Ghidra |
|---|---:|---:|---:|---:|---:|---:|---:|
| **all** | 887 | 665 | 780 | 656 | 558 | 170 | 72 |

## Wrong results where both compile

The same functions for both tools, so neither is judged on functions that the other could not attempt.

| program | both compile | GHOST wrong | Ghidra wrong | both wrong |
|---|---:|---:|---:|---:|
| **all** | 651 | 9 (1.4%) | 163 (25.0%) | 7 |

## Readability

Mean per function, over functions for which both print a body. Register names: distinct names, then uses.

| program | functions | lines GHOST | lines Ghidra | gotos GHOST | gotos Ghidra | casts GHOST | casts Ghidra | register names GHOST | register names Ghidra | register uses GHOST | register uses Ghidra |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **all** | 959 | 141.2 | 33.7 | 25.2 | 1.0 | 105.2 | 11.7 | 11.8 | 0.0 | 205.8 | 0.0 |

## Arguments and types, against the debug information

| tool | right number of arguments | argument width | argument kind and width | returns a value or not | return kind and width |
|---|---:|---:|---:|---:|---:|
| GHOST | 613 of 996 | 2044 of 2912 | 156 of 2912 | 800 of 996 | 22 of 996 |
| Ghidra | 965 of 996 | 2810 of 2912 | 1558 of 2912 | 947 of 996 | 488 of 996 |

Versions: `{"ghost": {"commit": "64a12e8", "engine": "10.0-titan.2", "decoder": "Capstone 5.0.6", "sha256": "c689c64d3be97cdd29560628a849c2f9b7d4d8f0347d8f760adbf10b3463a503"}, "ghidra": {"version": "12.2", "decompileTimeout": 30, "java": "jdk-25.0.5.1+2"}, "clang": "Apple clang version 21.0.0 (clang-2100.4.1.1)", "macOS": "27.2.1", "libraries": {"md4c": {"version": "0.5.2", "sha256": "55d0111d48fb11883aaee91465e642b8b640775a4d6993c2d0e7a8092758ef21"}, "tommath": {"version": "1.3.0", "sha256": "6d099e93ff00fa9b18346f4bcd97dcc48c3e91286f7e16c4ac5515a7171c3149"}}}`
