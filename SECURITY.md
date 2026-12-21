# Security model

## Trust boundaries

- The native analyzers and GhostLua treat imported instructions, debug metadata, tokens, string pools and source as data. GhostLua loads source and bytecode using parsers and keeps the original input unchanged.
- GhostCore runs in the local CLI subprocess when the app opens a file. The UI can cancel that subprocess. Lua chunks pass through explicit size, recursion, instruction and collection limits.
- GhostEMU evaluates supported scalar IR and promotes only proven local stack slots. GhostSYM uses the same evaluator with bounded bit-vector expressions and finite concrete domains. Guest state has no host API, process handle, network socket, system call, native code execution or direct file access.
- Reports and tool results may include untrusted text. The MCP server identifies provenance and keeps hardcoded tool schemas separate from imported data.
- SDK report descriptors select allowlisted groups and fields. They are bounded JSON values interpreted only when explicitly selected by the local user.

## MCP

GhostMCP binds HTTP to IPv4 loopback, checks Host and Origin, and requires a configured bearer token. Stdio inherits the local process's workspace; SQLite grants apply uniformly. Both transports share the emergency enable flag and private offline gate. Every project read is grant-checked in the worker and before responding. Source correlation checks the source and bytecode grants. Annotation writes remain opt-in and operate on local project records.

The native limits include a 128 MiB input cap and a 65,536-instruction traversal maximum. The Lua launcher caps input at 2 MiB and reports at 32 MiB. Source analysis has a separate 512 KiB budget. MCP uses per-page controls, a response cap, a worker deadline and request throttling. The SDK validates field types before handlers run.

Local SQLite and the running OS account are trusted. Hash verification detects mismatch relative to the stored digest. A party that can rewrite both the database and digest can substitute them. Audit records are for local accountability and are editable by the OS account. Imported source and binaries remain untrusted regardless of digest match. Remote tunnel credentials and account approvals are managed separately. [Privacy](docs/PRIVACY.md) · [MCP deployment](docs/MCP_SETUP.md)

## 5.0 controls

The HTTP binding caps bodies at 64 KiB through both the MCP handler and Node adapter. GhostMCP also uses the original loopback, token, request-budget and live revocation checks. Evidence and investigation data require explicit record sharing as well as project approval. A shared observation retains the analyst's unverified attribution separately from the engine observation. Atlas outputs are checked for live project approvals before delivery.

The program lab uses fixed guest code and bounded mappings. General guest execution, debugging and runtime sessions are outside the MCP surface. Formal inputs describe pure mathematical operations or straight-line scalar models from approved snapshots. There is no imported scripting runtime. Software inventory ships in GHOST-SBOM.cdx.json.

## 7.0 parser, image and proof boundaries

Python and JVM readers operate on bounded buffers under the existing permission-limited static helper launcher. They never load input into the associated interpreter or class loader. Image planning checks capture lengths and address arithmetic using exact integers. Unsafe mappings report blockers. The Unicorn engine remains in the separate fixture library. GhostProof solves bounded, declarative bit-vector and array specs. Its counterexamples must agree with the independent replay implementation before being reported.

Knowledge joins against current project grants and report revisions on query. The local GhostScript evaluator consumes a bounded declarative document and approved native report data. GhostBridge previews imports before its explicit write mode, validates snapshot identity, and blocks conflicts transactionally. No new remote write capabilities are enabled.


## Engineering review

See the [threat model](docs/THREAT_MODEL.md) and [security verification](docs/SECURITY_AUDIT.md) for the revised runtime, transport, registry, guest and local debugging boundaries.
