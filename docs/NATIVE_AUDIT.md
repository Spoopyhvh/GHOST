# Native semantics and decompiler audit

The audit compared GhostCLI output with LLVM instruction boundaries and names, independently compiled machine behavior and small arithmetic oracles. The audit input is `ghost-8.1-audited-input`. The three repairs are in `694f26c`. Both original fixture execution and compiled reconstruction ran for Apple ARM64 and the x86-64 Rosetta execution environment on the test host.

## Repaired findings

| Finding | Severity | Observed failure on 8.0 | Cause and repair | Independent regression |
|---|---|---|---|---|
| A64 instruction byte order | High | LLVM decoded add and ret from a big-endian AArch64 ELF object. Ghost decoded two unknown words. | The Capstone mode followed the data encoding of the ELF header. A64 uses little-endian instruction words in these objects. The decoder now separates instruction encoding from data byte order. | Cross-compile the same C source for big- and little-endian AArch64. Compare instruction addresses and mnemonics to llvm-objdump, preserve the reported file order and compile the reconstruction. |
| Native function attribution | High | The ELF function audit_adjust appeared as its unrelated data symbol audit_counter. In Mach-O an absolute constant at address four split the real function and gave a return-only suffix an invented function identity. | Every defined symbol at a decoded numeric address was eligible for discovery. Parsers now retain eligibility from the symbol type and its owning executable section. An ELF function declaration takes precedence over a heuristic name. Original symbols remain available for inspection. | LLVM nm distinguishes the data and absolute symbols. Ghost now reports one correctly named function in each of five independently compiled objects. |
| Masked shift count and flags | Medium | The x86-64 arithmetic model discarded the reaching comparison after an immediate shift by 64. A conditional return then became partial. | Shift translation marked every x86 shift as flag-clobbering, including an effective count of zero. The updated IR models flag preservation for an immediate masked to zero. Nonzero shifts still invalidate comparisons. | The fixture combines SHL, SAR and SHR with zero effective counts, a 32-bit comparison, a full-width input and two return sites. Native and recovered results agree with the C oracle. |

Arm describes the instruction encoding separately from the data encoding. ELF section ownership and symbol types identify the referent of a relocatable symbol. The Intel shift instruction reference specifies the flag behavior at count zero. [Arm big-endian implementation notes](https://developer.arm.com/community/arm-community-blogs/b/tools-software-ides-blog/posts/what-is-new-in-llvm-17) · [ELF symbol definitions](https://gabi.xinuos.com/elf/05-symtab.html) · [Intel instruction reference](https://cdrdv2-public.intel.com/874240/325462-090-sdm-vol-1-2abcd-3abcd-4.pdf)

## Held-out observations

- Five tiny objects contained one function that adds 19 with unsigned wraparound. Ghost matched both instruction boundaries and mnemonics in all five objects after repair. The recovered code passed 55 comparisons with both a compiled source reference and modular arithmetic. These are eleven input values for one algorithm on five target builds. The Linux and big-endian code was decoded and its reconstruction executed on the host. No big-endian hardware execution was available. [Object tests](../tests/audit_native_elf.py)
- The assembly fixture produced 30 machine, reconstruction and arithmetic comparisons. It also checked six conservative outcomes for operations involving stale flags, a shifted A64 operand, an x86 rotate, conditional selection and an x86 partial-register write. Each partial result contained diagnostics and emitted zero whole-function C statements. [Flag and width tests](../tests/audit_native_flags.py)
- Five new C functions were compiled for two ISAs at O0, O1 and O2. Five of the resulting 30 function builds produced whole-function reconstructions. Four represented interdependent arithmetic. One represented an optimized recursive source function. All 320 independently computed boundary cases for the five modeled builds agreed with both the original machine code and the compiled reconstruction. The other 25 builds returned partial results with diagnostics. This includes every aliased-pointer function and every multiple-exit loop in this corpus. The outcome demonstrates narrow semantic coverage under real compiler code generation. [Source](../fixtures/audit_native_flow.c) · [Oracle and coverage check](../tests/audit_native_flow.py)

## Historical counts

The rerun reproduced 226 tests in the joins suite, 278 in the compiler corpus and 1,296 in native_widths. The total of 1,800 counts loop iterations. Within native_widths the same zero-argument function runs 81 times on each ISA. Each one-argument function sees nine distinct arguments in the 81-iteration grid. The compiler corpus compares x86-derived C to a host-compiled source reference. The three-way width and held-out flow tests execute the x86 machine fixture through Rosetta when available. The separate 256 stack comparisons check two functions with a fixed grid on two architectures. These counts do not estimate semantic accuracy in the general population of programs.

## Coverage limits

The integer pass derives operations partly from formatted decoder operands. Shifted or extended arithmetic operands, arbitrary aliased memory, many arithmetic flag producers, indirect calls, floating point and SIMD can produce partial output. LLVM and the host C compiler share LLVM infrastructure. The independently written arithmetic oracles give an additional reference for the tested values. Program graphs, joins, phi nodes and optimized control flow were exercised. A general proof of transformation correctness remains open. Unguided local ELF text labels can remain ordinary symbol records. Analysis with colliding code-section addresses in relocatable objects still requires a section-qualified address model. Linear sweep and direct-call heuristics can still interpret inline data as instructions.

## Reproduction

Run `scripts/build.sh` from the repository. Each command below consumes only the in-tree sources or fixtures and writes temporary compiler outputs. Set `GHOST_TEST_CLI` to the built CLI in the detached 8.0 checkout to reproduce the two failing runners. The flow runner also functions as a baseline measurement. The JSON outputs and build logs are included in the 8.1 verification archive.

```sh
python3 tests/audit_native_elf.py
python3 tests/audit_native_flags.py
python3 tests/audit_native_flow.py
python3 tests/engine.py
python3 tests/architectures.py
python3 tests/semantics.py
python3 tests/corpus.py
python3 tests/native_widths.py
python3 tests/native_metadata.py
node tests/native_stack_proof.mjs
```

## Independent CFG and SSA checks

A separate test compiles three controlled assembly files for both architectures. LLVM disassembly supplies instruction addresses and branch targets. Global text symbols from llvm-nm delimit the functions. The test reconstructs block boundaries and edges, then removes each node in turn to find which destinations become unreachable. The reverse graph uses one synthetic exit shared by machine returns. Every reachable block in these fixtures can reach that exit. This checks postdominance on paths that reach a return. It gives no guarantee that arbitrary executions terminate.

For each modeled SSA operand the test walks backward to the first write of that register along every incoming path, stopping at a phi definition or the entry input. It checks the observed version at each use, validates phi inputs individually against the labeled predecessor, and compares the entire multiset of reported references. Live-in and live-out sets are checked by forward searches for a register read before the next write.

The 8.1 run checked 52 local edges and 156 immediate-parent values across 33 functions. Twenty-five functions exposed SSA. The check covered 18 phi incoming versions, 149 def-use links and 112 block live-in or live-out sets. Eight functions supplied partial analysis without SSA. Reversing two real incoming values at a loop phi and clearing a non-root dominator parent in temporary copies both triggered the expected verification failure. The 8.0 run also passed its available graphs. It supplied SSA for 24 of the same 33 functions. The independent check uses Ghost's normalized scalar IR for the identity of each register read or write. It can expose incorrect graph and version relationships even when the IR agrees on operand identity. Independent validation of those individual instruction semantics uses the machine-code oracles above. [CFG, dominator and SSA test](../tests/audit_native_cfg.py)

Reproduce with `python3 tests/audit_native_cfg.py` after the repository build. Set `GHOST_TEST_CLI` to a built baseline CLI for comparison.
