# Windows binary accuracy

The [round 8 corrections](#round-8-corrections) address the two highest-priority findings below. The original study measured GHOST at `b115f8d` reading linked Windows images on macOS. It separates parser coverage, function discovery, rendered call evidence and arithmetic behavior. A successful parse cannot establish decompilation accuracy. The separate [host port plan](WINDOWS_PORT.md) concerns running GHOST itself on Windows.

## Reader and analysis boundaries

Source locations below are relative to `Sources/GhostCore` at the measured revision.

| Evidence | Implemented | Limits |
|---|---|---|
| Image and target | `Formats.cpp:412–427`, `PE.cpp:3–58`, `Analysis.cpp:24–48` recognize PE32 and PE32+, select i386, AMD64 or ARM64 decoding, compute preferred virtual addresses and validate section intervals. | No standalone Windows COFF object loader. No ARM64EC or ARM64X dispatch. PE32 vs PE32+ identifies the optional header layout, not the processor by itself. |
| Imports | `PE.cpp:60–98` reads the ordinary import directory, lookup table or IAT fallback, library names, ordinal references and named slots. `Imports.hpp:6–42` matches a single slot or certain thunks. | No delay-load directory, dynamic API resolution, API-set translation or cross-module implementation lookup. An ordinal stays an ordinal. |
| Exports and starts | `PE.cpp:99–118` walks named exports. `Analysis.cpp:378–402` combines symbol candidates, entry and unwind evidence. | Ordinal-only exports get no export record. The export walker stores an RVA within the export directory as an ordinary address without decoding its forwarder string. An address in data does not identify code. |
| Unwind | `PE.cpp:119–133` reads AMD64 exception ranges and suppresses starts for chained records. `Analysis.cpp:389–397` uses independent ranges as trusted starts. | No decoding of Windows unwind operations into saved registers or frame offsets. `Unwind.hpp:222–231` needs rows that these records do not provide. No Windows ARM64 packed unwind decoding or SEH handler reconstruction. |
| Other directories | `PE.cpp:134–147` records base relocation RVAs and types. | No relocation application at a runtime base. The PE reader does not consume resources, PDB/CodeView debug references, TLS callbacks, load configuration or CLR metadata. |

The [PE specification](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format) distinguishes forwarders, named and ordinal exports, directory kinds and base relocation types. The [x64 unwind specification](https://learn.microsoft.com/en-us/cpp/build/exception-handling-x64?view=msvc-170) describes the additional frame evidence that is still absent.

## Microsoft x64 convention

- `Bridge.mm:847–852` selects the ABI hint. `CallingConvention.hpp:46–57` and `Semantics.mm:2928–2980` pair RCX, RDX, R8 and R9 with the corresponding XMM0–3 positions. Two plausible carriers at the same position become possible alternatives. The integer and vector result registers are RAX and XMM0. Other values read after a call may appear as unknown clobbers. They do not establish extra return fields.
- RBX, RBP, RSP, RDI, RSI and R12–15 survive an ordinary call by convention. Only the low 128 bits of XMM6–15 are preserved. There is no red zone. `Semantics.mm:2580,2636–2643` reserves the 32-byte shadow area and discards stale stack knowledge across calls. `tests/best_effort_calls.py:337–369`, `tests/best_effort_arguments.py:125–137` and `tests/best_effort_memory.py:238–287` check these behaviors with synthetic PE images.
- A fifth argument starts at caller RSP + 32 or callee entry RSP + 40. `CalleeEntry.hpp:21–27` disables entry stack-offset tracking for an ABI with shadow space. `Semantics.mm:3021–3059` requires the integer bank to appear full before exposing Windows outgoing stack slots. Missing register evidence or mixed positional arguments can hide a real slot.
- `CalleeEntry.hpp:19` and `Semantics.mm:2959–2971` specialize indirect-result evidence for Apple ARM64. Windows x64 hidden RCX results and pointers to by-value aggregates remain ordinary register and memory effects. `Imports.hpp:82–86` specializes only the Darwin stack probe. No equivalent for `__chkstk` is present. `__vectorcall`, source-level variadic typing and C++ object-return rules need separate evidence.
- `server/declaration-view.mjs:9–28` maps simple analyst declarations to these four integer positions and falls back for surplus arguments. `server/field-origin.mjs:13–21` and `server/call-memory.mjs:25,60` account for Microsoft carriers. The macOS comparison adapter in `tests/ghidra_compare/compare.py:50–56` uses System V registers on x86-64. Its eleven-library score cannot be carried over to PE.
- Windows ARM64 keeps an unknown call convention. PE32 i386 has disassembly but lacks the ARM64/x86-64 best-effort semantic pass (`CallingConvention.hpp:28–29`, `Semantics.mm:4068–4075`). The [Microsoft x64 convention](https://learn.microsoft.com/en-us/cpp/build/x64-calling-convention?view=msvc-170) supplies the reference rules for register positions, aggregates, stack arguments and nonvolatile state.

## Linked PE fixtures

[The fixture sources and checker](../tests/windows_accuracy) build a DLL and importing EXE for x86-64, ARM64 and i386, at O0 and O2. Apple Clang 21.0.0 and the installed Rust toolchain's LLD 21.1.3 COFF driver linked twelve freestanding images without headers, a Windows SDK or a CRT. Each linker map contributes seven C function addresses, excluding import entries, data and linker-generated thunks. GHOST only receives the linked image.

| Target | Expected starts | Starts found | Modeled | Best-effort body | Found without either body |
|---|---:|---:|---:|---:|---:|
| AMD64 | 28 | 27 | 2 | 25 | 0 |
| ARM64 | 28 | 26 | 9 | 17 | 0 |
| i386 | 28 | 26 | 0 | 0 | 26 |
| Total | 84 | 79 | 11 | 42 | 26 |

These counts measure recovery of expected starts. They do not score extra candidate starts, function ends or end-to-end program behavior. The checker compiled the printed statements of nine scalar-result leaves as host C with their known input registers and compared each against the original C for 256 input sets. All 2,304 comparisons matched. The two remaining modeled functions are the incomplete ARM64 aggregate returns below. No Windows executable ran on macOS.

### Findings at the original baseline

1. **Two incomplete modeled Windows ARM64 aggregate returns.** The DLL's `make_pair(a,b)` returns `{a+b,a^b}`. The O0 function at `0x1800010b0` loads x1 at `0x1800010e0`. The O2 function at `0x180001034` computes x1 with EOR at `0x18000103c`. Both modeled bodies omit that write and return only x0. In the O0 client, the call at `0x140001078` is immediately followed by a store of x1. The O2 client passes both registers directly to `read_pair`. This gives direct machine evidence of the second word despite the missing Windows ARM64 call convention. See the [Windows ARM64 ABI](https://learn.microsoft.com/en-us/cpp/build/arm64-windows-abi-conventions?view=msvc-170). Extend second-result protection to this target in a separately tested change.
2. **Two false non-returning calls on AMD64.** A harmless DLL function named `probe.dll!ExitThread` returns its argument plus seven. `Imports.hpp:66–74` strips the provider and matches the name alone. The unverified call in `same_name` gets `returns = "never, inferred"`, and the real add of 11 and return become unreachable comments at both O0 and O2. The call sites are `0x14000110c` and `0x1400010e4`. Require provider evidence for Windows-specific non-returning APIs and preserve fallthrough on ambiguous imports. Keep the positive and near-name cases from `tests/best_effort_noreturn.py:144–149`. Both this issue and the ARM64 omissions reproduced in two additional separate analyses per image with byte-identical JSON. LLVM objdump independently confirmed the instructions.
3. **Five missed starts.** Every miss was the ordinal-only DLL export `by_number`. Only AMD64 O0 recovered its start via independent unwind information. All six clients listed `probe.dll!#77` as an import. Walk unnamed export address table entries, retain ordinal identities and require evidence of executable code before treating one as a function.
4. **Six opaque forwarders.** All six client exports called `forwarded` pointed to the byte string `probe.four` in the export directory. GHOST returned the string address as an ordinary export. Decode and label a forwarder separately from a local function.
5. **Two call-evidence gaps.** AMD64 O0 `var_call` loads the IAT slot at `0x140002138` into RAX, then calls RAX. The import is unresolved. O2 calls through the slot directly and recovers `probe.dll!add_more`. AMD64 O2 `ordinal_call` resolves the ordinal but lists no arguments despite an unchanged incoming RCX. Track exact register provenance to the call and keep uncertain entry values explicitly possible.

On both AMD64 builds, the integer `stack_call` and variadic `var_call` calls listed RCX, RDX, R8 and R9 plus stack offsets 32 and 40. The 16-byte `make_pair` call listed RCX, RDX and R8. The following `read_pair` call listed RCX. These carriers agree with the fixture's hidden destination and by-reference input, without establishing the aggregate type.

## Round 8 corrections

The [complete PE ledger](../verification/best-effort/round8-pe-exports.csv) compares all 12 linked images at `7623c01` before and after the two Windows fixes. Every baseline digest agreed with the [round 7 ledger](../verification/best-effort/native-round7-exports.csv). The 84 expected starts, 79 recovered starts and 26 functions without bodies are unchanged. Nine functions remain modeled and 44 have best-effort bodies.

| Image | Function | Default export | Best-effort export |
|---|---|---|---|
| ARM64 O0 probe.dll | make_pair at 0x1800010b0 | Modeled to partial, omitted x1 load at 0x1800010e0 | Load retained, return marked with possible x1 |
| ARM64 O2 probe.dll | make_pair at 0x180001034 | Modeled to partial, omitted x1 EOR at 0x18000103c | EOR retained, return marked with possible x1 |
| AMD64 O0 client.exe | same_name at 0x140001100 | Unchanged | Call at 0x14000110c keeps the add of 11 and return reachable |
| AMD64 O2 client.exe | same_name at 0x1400010e0 | Unchanged | Call at 0x1400010e4 keeps the add of 11 and return reachable |

The two ARM64 default changes were confined to `blockers`, `firstBlocker` and the semantic fields `diagnostics`, `lines`, `memoryModel`, `normalizedDigest`, `status` and `style`. The [second-result check](LLIR_SPECIFICATION.md#scalar-returns-and-register-effects) knows x1 on Microsoft ARM64 PE32+ even though the general call convention stays unknown. Both returns are inferred. The checker observed x0 and x1 from each partial body on 256 inputs, compared both words against the original C, and detected a deliberately flipped bit in the high word on both builds. All 512 paired comparisons and all 2,304 earlier scalar comparisons passed on the host.

For PE, [non-returning calls](../Sources/GhostCore/Imports.hpp) require an exact provider and symbol pair. Only the ASCII case of the DLL is folded. The lookup is deliberately limited to listed pairs. For example, [ExitThread](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-exitthread) is recognized from Kernel32.dll and KernelBase.dll. The [runtime DLLs](https://learn.microsoft.com/en-us/cpp/c-runtime-library/crt-library-features?view=msvc-170) have separate entries. An unlisted provider, an ambiguous import or a differently cased export leaves the return behavior unknown. This is inference from the import table, without checking the loaded DLL.

The AMD64 calls to `probe.dll!ExitThread` stay unverified, with `returns = "not known"`. Their changed best-effort fields are `lines`, `omitted` and `stackChecks.agreed`. At O2 the incoming RCX argument is still absent, as in the earlier ordinal call. The two new checks establish fallthrough only. The five missing ordinal-only starts, six opaque forwarders and unresolved register-indirect import remain open. No Windows process was executed.

## Reproduction

Use the updated CLI, a Clang build with the three target backends and either `lld-link` on PATH or an explicit path to `rust-lld` or `lld`. The driver uses one linker thread. No package installation or downloads are involved.

```sh
GHOST_TEST_CLI="$PWD/dist/GhostCLI" PE_LINKER=/path/to/rust-lld \
  python3 tests/windows_accuracy/verify.py --keep build/pe-study
```

Use a fresh output directory or omit `--keep` for temporary files. The checker now requires both round 8 corrections. For a baseline comparison on the same files, run both CLIs on each saved DLL and EXE with `auto 0 65536`, once without extra options and once with `--best-effort`. The ledger digests cover the complete standard output of each invocation. Compare the saved maps, JSON and disassembly on the same compiler version. To measure actual Windows execution, run the original and a single substituted function in isolated Windows processes, validate both return words and memory effects, then expand to MSVC, exception handling and a separate Windows workload set.
