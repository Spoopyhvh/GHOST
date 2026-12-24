# Results

Written by `summary.py`. Explained in [README.md](README.md).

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
| zlib-arm64-O0 | 149 | 139 | 149 | 109 | 148 |
| zlib-arm64-O2 | 124 | 118 | 124 | 44 | 121 |
| zlib-x86_64-O0 | 152 | 142 | 152 | 104 | 150 |
| zlib-x86_64-O2 | 124 | 117 | 124 | 37 | 120 |
| cjson-arm64-O0 | 113 | 113 | 113 | 75 | 113 |
| cjson-arm64-O2 | 91 | 91 | 91 | 17 | 91 |
| cjson-x86_64-O0 | 113 | 112 | 113 | 80 | 113 |
| cjson-x86_64-O2 | 91 | 89 | 91 | 10 | 91 |
| heatshrink-arm64-O0 | 40 | 40 | 40 | 22 | 40 |
| heatshrink-arm64-O2 | 12 | 11 | 12 | 1 | 12 |
| heatshrink-x86_64-O0 | 40 | 40 | 40 | 13 | 40 |
| heatshrink-x86_64-O2 | 12 | 11 | 12 | 0 | 12 |
| **all** | 1061 | 1023 | 1061 | 512 | 1051 |

## Recompiled and run

Only functions whose replacement by a wrong one changes the workload's output.

| program | tested | GHOST compiles | Ghidra compiles | GHOST matches | Ghidra matches | only GHOST | only Ghidra |
|---|---:|---:|---:|---:|---:|---:|---:|
| zlib-arm64-O0 | 136 | 97 | 135 | 97 | 110 | 13 | 26 |
| zlib-arm64-O2 | 109 | 38 | 106 | 38 | 83 | 4 | 49 |
| zlib-x86_64-O0 | 137 | 92 | 137 | 90 | 129 | 3 | 42 |
| zlib-x86_64-O2 | 109 | 32 | 106 | 29 | 91 | 2 | 64 |
| cjson-arm64-O0 | 112 | 74 | 112 | 72 | 92 | 8 | 28 |
| cjson-arm64-O2 | 90 | 17 | 88 | 16 | 70 | 2 | 56 |
| cjson-x86_64-O0 | 112 | 79 | 111 | 79 | 100 | 5 | 26 |
| cjson-x86_64-O2 | 90 | 9 | 87 | 8 | 70 | 2 | 64 |
| heatshrink-arm64-O0 | 37 | 21 | 37 | 21 | 31 | 2 | 12 |
| heatshrink-arm64-O2 | 10 | 1 | 10 | 1 | 10 | 0 | 9 |
| heatshrink-x86_64-O0 | 37 | 13 | 37 | 13 | 35 | 0 | 22 |
| heatshrink-x86_64-O2 | 10 | 0 | 10 | 0 | 10 | 0 | 10 |
| **all** | 989 | 473 | 976 | 464 | 831 | 41 | 408 |

## Readability

Mean per function, over functions for which both print a body. Register names: distinct names, then uses.

| program | functions | lines GHOST | lines Ghidra | gotos GHOST | gotos Ghidra | casts GHOST | casts Ghidra | register names GHOST | register names Ghidra | register uses GHOST | register uses Ghidra |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| zlib-arm64-O0 | 139 | 114.5 | 22.2 | 19.2 | 0.0 | 90.1 | 16.7 | 9.1 | 0.0 | 163.6 | 0.0 |
| zlib-arm64-O2 | 118 | 116.3 | 42.6 | 23.0 | 0.8 | 89.5 | 31.3 | 13.1 | 0.0 | 167.9 | 0.0 |
| zlib-x86_64-O0 | 142 | 111.8 | 22.6 | 14.5 | 0.0 | 92.0 | 17.9 | 8.1 | 0.0 | 168.1 | 0.0 |
| zlib-x86_64-O2 | 117 | 129.0 | 40.9 | 22.0 | 1.1 | 86.2 | 29.0 | 11.9 | 0.1 | 191.0 | 0.3 |
| cjson-arm64-O0 | 113 | 76.0 | 14.0 | 15.8 | 0.2 | 45.6 | 5.0 | 7.5 | 0.0 | 95.2 | 0.0 |
| cjson-arm64-O2 | 91 | 71.3 | 27.3 | 15.3 | 1.0 | 39.6 | 9.2 | 10.6 | 0.0 | 94.4 | 0.0 |
| cjson-x86_64-O0 | 112 | 71.6 | 13.3 | 11.9 | 0.1 | 44.0 | 4.8 | 7.8 | 0.0 | 97.7 | 0.0 |
| cjson-x86_64-O2 | 89 | 72.9 | 23.8 | 12.0 | 0.7 | 29.0 | 8.1 | 10.5 | 0.0 | 103.6 | 0.0 |
| heatshrink-arm64-O0 | 40 | 59.6 | 13.0 | 7.2 | 0.0 | 49.9 | 7.8 | 9.0 | 0.0 | 91.8 | 0.0 |
| heatshrink-arm64-O2 | 11 | 82.5 | 32.5 | 18.0 | 1.5 | 66.5 | 21.0 | 10.2 | 0.0 | 109.2 | 0.0 |
| heatshrink-x86_64-O0 | 40 | 57.9 | 13.1 | 5.2 | 0.0 | 45.7 | 7.3 | 8.3 | 0.0 | 97.7 | 0.0 |
| heatshrink-x86_64-O2 | 11 | 96.1 | 33.2 | 17.2 | 1.2 | 45.4 | 18.0 | 10.9 | 0.0 | 142.5 | 0.0 |
| **all** | 1023 | 94.7 | 25.0 | 16.1 | 0.4 | 66.0 | 15.3 | 9.7 | 0.0 | 135.5 | 0.0 |

## Arguments and types, against the debug information

| tool | right number of arguments | argument width | argument kind and width | returns a value or not | return kind and width |
|---|---:|---:|---:|---:|---:|
| GHOST | 619 of 1061 | 1573 of 2135 | 153 of 2135 | 863 of 1061 | 90 of 1061 |
| Ghidra | 1036 of 1061 | 2041 of 2135 | 813 of 2135 | 933 of 1061 | 359 of 1061 |

## Why a tested function did not match

GHOST:

- 478: uses an operation without a stated meaning
- 38: no body: Function exceeds 128 blocks or 512 instructions in the semantic pass.
- 9: runs, wrong result, crash or endless loop

Ghidra:

- 145: runs, wrong result, crash or endless loop
- 6: uses an operation without a stated meaning
- 2: is not valid C: too few arguments to function call, single argument 'param_1' was not specified
- 1: is not valid C: redefinition of label 'LAB_100009e84'
- 1: is not valid C: assigning to 'undefined8' (aka 'unsigned long long') from incompatible type 'void'
- 1: is not valid C: passing 'double' to parameter of incompatible type 'char *'
- 1: is not valid C: use of undeclared identifier '_local_48'; did you mean 'local_48'?
- 1: is not valid C: too few arguments to function call, expected at least 4, have 3

