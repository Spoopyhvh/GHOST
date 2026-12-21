# Operation Titan baseline

The final local 9.2 implementation is **5a315fa3e9a8dd88a10150dafd778e1f81bcb41a** on efficiency/9.2-operation-efficiency. The annotated tag object for ghost-9.2-development-base is 89b4455418bf3c92f59336c43fbb73696483da1e. Its target commit is cc8bb25d9eb5ac063086107d5f8122efc582391a, the same commit as ghost-9.1-operation-integrity-ii. The recoverable Titan base branch points to 5a315fa. The separate Titan worktree preserves the two original uncommitted reports.

## Release evidence

The build log records a signed app build. The historical release log in the original checkout ends at the invocation of the strict A/B benchmark. No terminal status or final 9.2 release tag is present. Standalone older JSON results cannot establish that the interrupted invocation completed. The fresh strict A/B, cache benchmark, relocated signed app/CLI/MCP, signature verification and plist lint each succeeded independently. The five archived 9.1 release checksums verified.

## Reconstruction

| Workload | Baseline | Scope |
|---|---:|---|
| Historical control-flow variants | 20/30 | Historical release log. Finite comparisons on compiled leaves |
| Independent C builds | 11/42 | Fresh clean build. Seven functions, two architectures, three optimizations, 289 inputs per variant |
| Original and reconstructed executions | 12,138 and 3,179 | Independent C holdout, respectively |
| Reachable IR coverage | 1,023/1,136 nonopaque rows | Instruction-level diagnostic. Some rows describe only a projection |
| Four generated seeds | 6,414 complete on samples, 800 correct projections, 5,585 declined, 1 unsupported | Reproduced all 12,800 variants. Zero observed mismatches |
| Historical formal comparison pairs | 5,640 | 2,150 equivalent, 1,355 different, 1,516 unsupported, 552 incomparable, 67 inconclusive |
| Historical parser invocations | 83,840 | 14,890 native sanitizer invocations. The other language paths have a different instrumentation scope |

The 31 declined independent C variants include all six variants each of narrowing arithmetic, pointer loads, floating point and indirect calls. The other seven declines occur in mixed-width scalar expressions and nested control flow. Diagnostics overlap. Original report rows can name several blockers for the same variant. The C suite compares returns against a separate oracle and compiles the emitted C. Neither the generated corpus nor the C suite checks complete architectural state.

The Compact, Standard and Full catalogs exposed 8, 32 and 96 read tools respectively. Five writes remain opt-in. Actual model token consumption was not instrumented in this rerun. Type recovery, structures, global aliases, stripped function recall and heap effects lack labeled baseline truth in the C suite. Treat these quantities as unmeasured.

[Reproduced holdout](../verification/titan/holdout-9.2.json) · [Instruction inventory](../verification/titan/inventory-9.2.json) · [Generated seeds](../verification/titan/generated-9.2.json) · [Protocol A/B](../verification/titan/mcp-9.2.json) · [Cache benchmark](../verification/titan/cache-9.2.json)

## Clean release-suite reproduction

A separate local clone at 5a315fa completed scripts/build.sh and the entire default scripts/test.sh with exit 0. This rerun includes HTTP, the strict A/B test, the cache benchmark, relocated runtime, deep signature check and plist lint. The conditional six-interpreter Lua, Unicorn, previous-release migration and extra fuzz paths require explicit environment settings and are distinct from the default suite. This establishes a verified development base while preserving the historical release record. [Full reproduction log](../verification/titan/release-9.2-reproduced.log)
