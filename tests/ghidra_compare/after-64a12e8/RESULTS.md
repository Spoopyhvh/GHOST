## Function starts

Stripped program as shipped, then the same program linked without its table of function starts.

| program | starts | GHOST found/missed/extra | Ghidra | GHOST, no table | Ghidra, no table |
|---|---:|---:|---:|---:|---:|
| zlib-arm64-O0 | 150 | 150 / 0 / 2 | 150 / 0 / 0 | 105 / 45 / 0 | 146 / 4 / 0 |
| zlib-arm64-O2 | 125 | 125 / 0 / 0 | 125 / 0 / 0 | 94 / 31 / 0 | 62 / 63 / 7 |
| zlib-x86_64-O0 | 153 | 153 / 0 / 0 | 153 / 0 / 0 | 141 / 12 / 0 | 143 / 10 / 0 |
| zlib-x86_64-O2 | 125 | 125 / 0 / 0 | 125 / 0 / 1 | 111 / 14 / 0 | 87 / 38 / 1 |
| cjson-arm64-O0 | 114 | 114 / 0 / 0 | 114 / 0 / 0 | 71 / 43 / 0 | 113 / 1 / 0 |
| cjson-arm64-O2 | 92 | 92 / 0 / 0 | 92 / 0 / 1 | 66 / 26 / 0 | 45 / 47 / 2 |
| cjson-x86_64-O0 | 114 | 114 / 0 / 0 | 114 / 0 / 0 | 113 / 1 / 0 | 114 / 0 / 0 |
| cjson-x86_64-O2 | 92 | 92 / 0 / 0 | 92 / 0 / 3 | 79 / 13 / 0 | 77 / 15 / 3 |
| heatshrink-arm64-O0 | 41 | 41 / 0 / 1 | 41 / 0 / 0 | 35 / 6 / 0 | 41 / 0 / 0 |
| heatshrink-arm64-O2 | 13 | 13 / 0 / 0 | 13 / 0 / 0 | 11 / 2 / 0 | 7 / 6 / 1 |
| heatshrink-x86_64-O0 | 41 | 41 / 0 / 0 | 41 / 0 / 0 | 40 / 1 / 0 | 40 / 1 / 0 |
| heatshrink-x86_64-O2 | 13 | 13 / 0 / 0 | 13 / 0 / 0 | 12 / 1 / 0 | 8 / 5 / 0 |
| **all** | 1073 | 1073 / 0 / 3 | 1073 / 0 / 5 | 878 / 195 / 0 | 883 / 190 / 14 |

## Bodies

Complete: a body is printed and contains no operation that the tool leaves without a stated meaning.

| program | functions | GHOST body | Ghidra body | GHOST complete | Ghidra complete |
|---|---:|---:|---:|---:|---:|
| zlib-arm64-O0 | 149 | 139 | 149 | 137 | 148 |
| zlib-arm64-O2 | 124 | 118 | 124 | 92 | 121 |
| zlib-x86_64-O0 | 152 | 142 | 152 | 141 | 150 |
| zlib-x86_64-O2 | 124 | 117 | 124 | 86 | 120 |
| cjson-arm64-O0 | 113 | 113 | 113 | 97 | 113 |
| cjson-arm64-O2 | 91 | 91 | 91 | 35 | 91 |
| cjson-x86_64-O0 | 113 | 112 | 113 | 100 | 113 |
| cjson-x86_64-O2 | 91 | 89 | 91 | 26 | 91 |
| heatshrink-arm64-O0 | 40 | 40 | 40 | 39 | 40 |
| heatshrink-arm64-O2 | 12 | 11 | 12 | 9 | 12 |
| heatshrink-x86_64-O0 | 40 | 40 | 40 | 38 | 40 |
| heatshrink-x86_64-O2 | 12 | 11 | 12 | 8 | 12 |
| **all** | 1061 | 1023 | 1061 | 808 | 1051 |

## Recompiled and run

Only functions whose replacement by a wrong one changes the workload's output.

| program | tested | GHOST compiles | Ghidra compiles | GHOST matches | Ghidra matches | only GHOST | only Ghidra |
|---|---:|---:|---:|---:|---:|---:|---:|
| zlib-arm64-O0 | 136 | 124 | 135 | 124 | 111 | 19 | 6 |
| zlib-arm64-O2 | 109 | 81 | 106 | 81 | 83 | 15 | 17 |
| zlib-x86_64-O0 | 137 | 126 | 137 | 126 | 129 | 3 | 6 |
| zlib-x86_64-O2 | 109 | 76 | 106 | 76 | 91 | 5 | 20 |
| cjson-arm64-O0 | 112 | 96 | 112 | 96 | 92 | 11 | 7 |
| cjson-arm64-O2 | 90 | 34 | 88 | 34 | 70 | 3 | 39 |
| cjson-x86_64-O0 | 112 | 99 | 111 | 99 | 100 | 5 | 6 |
| cjson-x86_64-O2 | 90 | 25 | 87 | 25 | 70 | 3 | 48 |
| heatshrink-arm64-O0 | 37 | 36 | 37 | 36 | 31 | 5 | 0 |
| heatshrink-arm64-O2 | 10 | 9 | 10 | 9 | 10 | 0 | 1 |
| heatshrink-x86_64-O0 | 37 | 35 | 37 | 35 | 35 | 0 | 0 |
| heatshrink-x86_64-O2 | 10 | 8 | 10 | 8 | 10 | 0 | 2 |
| **all** | 989 | 749 | 976 | 749 | 832 | 69 | 152 |

## Wrong results where both compile

The same functions for both tools, so neither is judged on functions that the other could not attempt.

| program | both compile | GHOST wrong | Ghidra wrong | both wrong |
|---|---:|---:|---:|---:|
| zlib-arm64-O0 | 124 | 0 (0.0%) | 19 (15.3%) | 0 |
| zlib-arm64-O2 | 81 | 0 (0.0%) | 15 (18.5%) | 0 |
| zlib-x86_64-O0 | 126 | 0 (0.0%) | 3 (2.4%) | 0 |
| zlib-x86_64-O2 | 76 | 0 (0.0%) | 5 (6.6%) | 0 |
| cjson-arm64-O0 | 96 | 0 (0.0%) | 11 (11.5%) | 0 |
| cjson-arm64-O2 | 33 | 0 (0.0%) | 2 (6.1%) | 0 |
| cjson-x86_64-O0 | 99 | 0 (0.0%) | 5 (5.1%) | 0 |
| cjson-x86_64-O2 | 24 | 0 (0.0%) | 2 (8.3%) | 0 |
| heatshrink-arm64-O0 | 36 | 0 (0.0%) | 5 (13.9%) | 0 |
| heatshrink-arm64-O2 | 9 | 0 (0.0%) | 0 (0.0%) | 0 |
| heatshrink-x86_64-O0 | 35 | 0 (0.0%) | 0 (0.0%) | 0 |
| heatshrink-x86_64-O2 | 8 | 0 (0.0%) | 0 (0.0%) | 0 |
| **all** | 747 | 0 (0.0%) | 67 (9.0%) | 0 |

## Readability

Mean per function, over functions for which both print a body. Register names: distinct names, then uses.

| program | functions | lines GHOST | lines Ghidra | gotos GHOST | gotos Ghidra | casts GHOST | casts Ghidra | register names GHOST | register names Ghidra | register uses GHOST | register uses Ghidra |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| zlib-arm64-O0 | 139 | 114.6 | 22.2 | 19.2 | 0.0 | 92.0 | 16.7 | 9.0 | 0.0 | 164.4 | 0.0 |
| zlib-arm64-O2 | 118 | 116.8 | 42.6 | 23.0 | 0.8 | 94.1 | 31.3 | 13.1 | 0.0 | 169.2 | 0.0 |
| zlib-x86_64-O0 | 142 | 111.9 | 22.6 | 14.5 | 0.0 | 94.9 | 17.9 | 7.9 | 0.0 | 168.2 | 0.0 |
| zlib-x86_64-O2 | 117 | 131.3 | 40.9 | 22.0 | 1.1 | 96.4 | 29.0 | 11.5 | 0.1 | 192.7 | 0.3 |
| cjson-arm64-O0 | 113 | 76.3 | 14.0 | 15.8 | 0.2 | 46.9 | 5.0 | 7.6 | 0.0 | 96.4 | 0.0 |
| cjson-arm64-O2 | 91 | 71.7 | 27.3 | 15.3 | 1.0 | 41.8 | 9.2 | 10.7 | 0.0 | 96.1 | 0.0 |
| cjson-x86_64-O0 | 112 | 71.8 | 13.3 | 11.9 | 0.1 | 45.1 | 4.8 | 7.6 | 0.0 | 98.3 | 0.0 |
| cjson-x86_64-O2 | 89 | 74.3 | 23.8 | 12.0 | 0.7 | 33.8 | 8.1 | 10.2 | 0.0 | 105.8 | 0.0 |
| heatshrink-arm64-O0 | 40 | 59.8 | 13.0 | 7.2 | 0.0 | 51.8 | 7.8 | 9.0 | 0.0 | 92.4 | 0.0 |
| heatshrink-arm64-O2 | 11 | 84.5 | 32.5 | 18.0 | 1.5 | 80.5 | 21.0 | 10.1 | 0.0 | 112.8 | 0.0 |
| heatshrink-x86_64-O0 | 40 | 58.0 | 13.1 | 5.2 | 0.0 | 49.3 | 7.3 | 7.8 | 0.0 | 97.7 | 0.0 |
| heatshrink-x86_64-O2 | 11 | 103.0 | 33.2 | 17.2 | 1.2 | 77.6 | 18.0 | 10.2 | 0.0 | 149.3 | 0.0 |
| **all** | 1023 | 95.3 | 25.0 | 16.1 | 0.4 | 70.0 | 15.3 | 9.5 | 0.0 | 136.7 | 0.0 |

## Arguments and types, against the debug information

| tool | right number of arguments | argument width | argument kind and width | returns a value or not | return kind and width |
|---|---:|---:|---:|---:|---:|
| GHOST | 619 of 1061 | 1573 of 2135 | 153 of 2135 | 863 of 1061 | 90 of 1061 |
| Ghidra | 1036 of 1061 | 2041 of 2135 | 813 of 2135 | 933 of 1061 | 359 of 1061 |

## Why a tested function did not match

GHOST:

- 202: uses an operation without a stated meaning
- 38: no body: Function exceeds 128 blocks or 512 instructions in the semantic pass.

Ghidra:

- 144: runs, wrong result, crash or endless loop
- 6: uses an operation without a stated meaning
- 2: is not valid C: too few arguments to function call, single argument 'param_1' was not specified
- 1: is not valid C: redefinition of label 'LAB_100009e84'
- 1: is not valid C: assigning to 'undefined8' (aka 'unsigned long long') from incompatible type 'void'
- 1: is not valid C: passing 'double' to parameter of incompatible type 'char *'
- 1: is not valid C: use of undeclared identifier '_local_48'; did you mean 'local_48'?
- 1: is not valid C: too few arguments to function call, expected at least 4, have 3

