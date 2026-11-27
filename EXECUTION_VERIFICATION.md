# Local guest execution and debugger verification

## Supported program contract

The optional Unicorn 2.1.4 lab can now admit a separately built thin Mach-O executable from a local development directory. The local caller supplies its SHA-256, CPU, exported function symbol, and argument type. A digest identifies bytes. The caller is responsible for owning or having authorization for the program. The lab captures one bounded regular file through one descriptor and rejects final-component symlinks. Each session retains those bytes even when a later build replaces the path. The lab never launches the selected image as a host process.

The accepted ABI is either `uint64_t f(const uint64_t values[4], uint64_t scalar)` or `double f(const double values[4], double scalar)`. ARM64 receives the pointer in X0 and its scalar in X1 or D0. x86-64 receives the pointer in RDI and its scalar in RSI or XMM0. Four eight-byte words form the complete input object. Both integer and binary64 words use hexadecimal input and output. Binary64 inputs must be finite. Results report the raw low 64 bits of the ABI return register. The floating-point control state uses round-to-nearest with gradual underflow.

Admission requires a static executable with exactly one exported arithmetic function beginning in its sole `__TEXT,__text` section. The local GhostCLI decodes the captured bytes. GhostVM validates the Mach-O map. The leaf verifier checks each instruction against the original file offset and length, enforces consecutive complete text coverage, verifies defined data registers, and admits fixed, aligned in-bounds array loads. It accepts selected integer addition, subtraction, multiplication and bitwise operations, and binary64 add, subtract and multiply. Some valid code shapes for these operations remain unsupported. Only the terminal ABI return can transfer control. Imports, binding, rebasing, relocations, stores, stack frames, loops, additional sections, dynamic loading and guest OS services are outside the contract. The loader ignores captured thread state and uses a fresh virtual CPU with the selected calling convention. Apple's headers define the load commands and fields used by preflight. [Mach-O loader definitions](https://github.com/apple-oss-distributions/xnu/blob/main/EXTERNAL_HEADERS/mach-o/loader.h)

All guest regions for this ABI are read-only or read/execute. Guard reservations surround the virtual stack, input page, and return sentinel. A runtime hook permits data reads only within the four input elements or the x86 return slot during the verified return. Every next instruction pointer must match the validated successor. Host environment services, signals and imported function hooks have no guest implementation. Unicorn provides CPU emulation, memory mapping, hooks and saved register contexts. [Unicorn programming documentation](https://www.unicorn-engine.org/docs/tutorial.html)

| Resource | Bound |
|---|---|
| Captured file, code bytes, decoded instructions | 64 KiB, 512 bytes, 48 instructions |
| Mapped image | 256 KiB, plus one stack page and one input page |
| Time per run | 1–500 ms, 250 ms default |
| Per run | 1–128 steps, up to 64 retained trace entries |
| Per session | 256 attempted instructions including replay |
| Memory inspector | 1–64 bytes per read, restricted to the named region |

The Python session supports instruction stepping, register inspection, breakpoints, region watchpoints, cancellation between instructions using `threading.Event`, and same-session snapshot restoration. A retained fault restores as a fault. Restoring a snapshot preserves the lifetime instruction charge. The local interface is separate from GhostMCP and GhostUI. Existing shipped fixed-image and embedded-fixture lab commands retain their public behavior. The new loader relies on the local built GhostCLI and the Node runtime in the built GHOST.app bundle.

## Run the owned examples

From the repository root, build the app and install the optional lab with the existing `scripts/build.sh` and `scripts/install-emulation-lab.sh` workflows. Run the verification commands on an Apple Silicon development machine with Apple Clang and local JIT permission.

```sh
.deps/bin/python -I tests/guest_leaf_execution.py
.deps/bin/python -I tests/emulation_lab.py
.deps/bin/python -I tests/emulation_image.py
.deps/bin/python -I tests/audit_guest.py
python3 -I tests/trace_fixture_identity.py
python3 -I Sources/GhostTrace/fixture.py --launch-fixture
```

Compile and inspect a locally owned Mach-O using an explicit file digest. Here the array is `[1, 2, 3, 4]`, the scalar is 5, and the expected integer result is `0x16`.

```sh
builddir="$(mktemp -d)"
xcrun clang -arch arm64 -O2 -mmacosx-version-min=14 -fomit-frame-pointer \
  -ffreestanding -fno-stack-protector -fno-builtin -nostdlib \
  -DGHOST_LEAF_WEIGHTED -Wl,-static -Wl,-no_uuid -Wl,-no_fixup_chains \
  -Wl,-e,_ghost_weighted fixtures/guest_leaf_kernels.c -o "$builddir/weighted"
shasum -a 256 "$builddir/weighted"
.deps/bin/python -I Sources/GhostEMU/leaf_guest.py "$builddir/weighted" \
  --approve-sha256 <reviewed-sha256> --arch arm64 --abi u64 --symbol _ghost_weighted \
  --array 0x1 0x2 0x3 0x4 --scalar 0x5
```

Replace `<reviewed-sha256>` with the hexadecimal digest from the reviewed build. For floating-point work, use `-ffp-contract=off`. Fused multiply-add is outside the binary64 instruction subset. The optional local emulation dependency requires JIT permission in the execution environment. Normal LLDB authorization is independently required for the debugger test.

## Observed results

| Check | Result |
|---|---|
| New leaf guest arithmetic | 144 matched return values across three C functions, two ISAs, two optimization levels and 12 input vectors per function. Apple Clang emitted six distinct images. Each function's O1 and O2 images were byte-identical. |
| Independent references | Separately compiled ARM64 O0 reference libraries and independently expressed Python formulas agreed on every input. Binary64 comparisons used the exact returned bit pattern, including a subnormal and a signed zero. x86-64 used the same independent references through its own virtual ABI. |
| Guest session controls | All 144 cases checked ABI stack alignment, mapping permissions, a breakpoint, a memory watchpoint, pause on cancellation, resume, snapshot restoration, exact trace replay and unchanged input bytes. |
| Local interface and admission | Three local CLI executions returned the expected bits. Twenty rejection cases covered identity, architecture, wrong symbol, wrong ABI, a larger array contract, stores, nonfinite input, dynamic libraries and a final symlink. Both architectures retained the original approved capture after an independently built file replaced its path. |
| Prior guest checks | All 50 original machine-code fixture comparisons, 64 original Mach-O image comparisons, and ten ABI, fault and snapshot assertions passed. |
| Authorized host debugging | The test captured the SHA-256-pinned debugger source before compiling a private copy. Changing the source produced a rejection before either compiler or debugger started. The authorized fixed LLDB workflow reached all eight assertions, recorded 12 command events and exited with status zero. |

The run artifacts under `dist/v90/execution` include `leaf.json`, `legacy-lab.log`, `legacy-image.json`, `legacy-state.json`, `debug-source-identity.log`, and `lldb-authorized.json`. These results cover three small leaf functions and the separate fixed debugging fixture. They establish neither comprehensive numerical coverage nor general macOS process emulation. Host code in the verification oracle comes only from the maintained self-authored C file. Imported executable bytes are never used as native reference code.
