# Native workstation verification

The actual GHOST 9.0 UI ran in a separately identified, ad hoc re-signed copy with the final bundle's identical UI machine code. Test files belonged to the repository. The registry contained synthetic historical approvals and ran offline. The workflow recorded 16 native accessibility observations and nine app-only screenshots.

| Workflow | Observed result |
|---|---|
| Native open and analysis coverage | The overlapping-stack function displayed seven recognized reachable operations and local byte SSA. A second function showed incomplete memory and partial reconstruction. |
| Diagnostic navigation | Clicking the uninitialized stack diagnostic took Assembly to the actual LDR at 0x90. The earlier candidate used the function start. |
| History and privacy | Two unreviewed grants displayed access paused. Hold-all made both held. Revoking one left one held. No sharing confirmation occurred. |
| Verified local backup | Selecting a test directory created a 290,816-byte SQLite file. Integrity and foreign-key checks passed. Project IDs, stored fixture bytes, hold and revoke decisions, the private state and zero MCP requests matched the source. |
| Lua prototype workspace | A selected prototype displayed its bytecode, reconstructed multiple return values and CFG. Selecting the graph node returned to bytecode. |

[Coverage screenshot](../dist/v90/desktop/final/modeled.jpg) · [Diagnostic jump](../dist/v90/desktop/final/diagnostic-jump.jpg) · [Paused grant review](../dist/v90/desktop/final/review-paused.jpg) · [Backup confirmation](../dist/v90/desktop/final/backup-complete.jpg) · [Verification records](../dist/v90/desktop/final/verification.json)

GHOST Settings retains the transport, credential, startup, offline and disconnect controls. Backend fixtures exercise permissions and prior research-record operations. A full desktop retest of every Operation Integrity workflow, individual active-client identity, multi-project window isolation, general guest execution and a live debugger workspace remain open. [Earlier desktop observations](DESKTOP_AUDIT.md) · [Reusable native test](../tests/ascension_desktop.mjs)

## Paired startup

Five paired process launches alternated 8.1 and 9.0 on the same Mac. An AppKit and accessibility probe followed only the PID it had just started in a fresh registry. Median AppKit launch completion was 125.82 ms on 8.1 and 126.36 ms on 9.0. Median first accessible window was 368.41 and 357.39 ms. The measured ranges were 358.42–2,544.31 and 345.80–2,505.01 ms. The first observation in each copy dominated the tail. Disk and system caches remained under macOS control. These samples give no reliable general startup improvement. [Raw launch observations](../dist/v90/desktop/startup.json) · [PID-scoped probe](../tests/audit_native_startup.swift)
