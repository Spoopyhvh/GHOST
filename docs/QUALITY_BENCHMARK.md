# Independent evaluation

Run python3 tests/heldout_quality.py after building GHOST. To compare with a separate audited build, add --cli PATH/TO/GhostCLI. The held-out C source contains five functions compiled independently of Ghost at -O1 and -O2 for ARM64 and x86-64. It is separate from the earlier native stack development fixture. The evaluator compares function starts to LLVM nm, instruction boundaries and mnemonic spellings to LLVM objdump, and same-function direct CFG edges to the independent listing. The timed process includes CLI startup and serialization, and Darwin wait4 provides peak RSS.

| Observation | Result across four objects |
|---|---:|
| Function discovery | 20 correct of 20 reported and 20 expected |
| Instruction boundaries | 334 correct of 334 reported and 334 expected |
| Exact normalized mnemonic spellings | 308 of 334 |
| Supported direct CFG edges | 72 correct of 72 reported and 72 expected |
| Successful reconstructed native executions | 162 |
| Incorrect reconstructed native executions | 0 in the modeled subset |

The normalized spelling check removes selected x86 width suffixes. Remaining differences include different decoder spellings and aliases, so the metric is agreement on displayed mnemonic names. Held-out ARM64 word arithmetic still uses a compiler idiom beyond the scalar model. Across the two builds, the 7.0 baseline reported all selected candidates partial. The new x86-64 wide stack cases emit code that was compiled and compared against the source. Eight per-image gate/loop cases and the two ARM64 word cases remained partial. External-memory and floating-point routines are also present in the snapshot coverage log. Summary counts describe this corpus only. Each 8.0 CLI invocation measured about 11–13 ms and 9.1–9.7 MiB peak RSS on the test host. These are single measurements for each object.

The development corpus independently compiled 256 reconstructed native cases. Solver comparison proved the cross-ISA leaf return under its ABI assumptions, and a counterexample against the changed function was checked with compiled host reference code. The executable-backed lab checked 64 runs across both architectures and optimization levels against a separately built host C oracle and an integer formula. Six Lua runtime families contributed 72 supported assertions, 12 partial cases, one unsupported format case, and zero incorrect results in the targeted suite. [Native held-out data](../dist/v8/heldout.json) · [7.0 comparison](../dist/v8/baseline/heldout.json) · [Guest lab](../dist/v8/guest-image.json) · [Lua evaluation](../dist/v8/lua-reconstruction.json)

Cross-version function matching precision on an external corpus, broader precision/recall by executable format, failure rates on arbitrary binaries, and multi-host timing remain unmeasured.
