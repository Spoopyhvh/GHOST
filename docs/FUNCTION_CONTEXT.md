# Native function context through GhostMCP

An operator can enable `ghost_get_function_context` when starting GhostMCP. It composes byte-checked instructions, saved pseudocode, recovered control-flow edges, diagnostics, modeling limitations and independently shared evidence in a single read. Existing servers retain their original discovery surface by default.

## Enabling the operation

For a packaged stdio configuration, keep the existing absolute path to `GHOST.app/Contents/Resources/GhostMCP` and add `"--function-context"` to the server's `args` array. Restart the server and refresh tool discovery. A checkout launcher accepts the same option. The equivalent environment setting is `GHOST_FUNCTION_CONTEXT=1`.

```sh
# Stdio
GHOST.app/Contents/Resources/GhostMCP --function-context

# Existing authenticated loopback configuration, with GHOST_TOKEN already supplied
GHOST.app/Contents/Resources/GhostMCP --http --function-context
```

The operation is read-only. Enabling it requires neither a write grant nor publication of additional projects or records. With write tools disabled, opt-in discovery adds one tool to the original 88.

## Request

The required inputs are an approved `project` identifier and a native function's hexadecimal start `address`. The optional `limit` sets a page size of 1–16 rows per section and defaults to 8. Each member of `offsets` is an independent nonnegative row offset up to 1,000,000. Offsets and totals count rows in that section alone. Omitted offsets start at zero.

```json
{
  "project": "<approved 64-character lowercase project ID>",
  "address": "0x0",
  "limit": 4,
  "offsets": {
    "instructions": 0,
    "pseudocode": 0,
    "edges": 0,
    "evidence": 0,
    "diagnostics": 0,
    "limitations": 0
  }
}
```

Use a section's returned `next` for its next page. Include the returned `snapshot.reportRevision` as the optional top-level `reportRevision` on later calls to reject reanalysis between pages. Evidence pages reflect current sharing. A concurrent publish or withdrawal can change their contents between calls. The response includes the existing GHOST provenance and project envelope, a measured source SHA-256, the producer revision, the function's byte interval SHA-256, and the observed basis for identifying its start.

## Interpretation

- The operation checks the source hash against the stored import hash when one exists. It compares the function's file interval with the saved interval hash when present and checks each returned instruction against its recorded file bytes. Missing legacy hashes are returned as JSON null.
- Pseudocode follows the existing decompiler's modeled or block-local output. Its status, basis, limitations and diagnostics accompany it. Saved historical snapshots retain their original engine revision. Reimport the same input locally to request analysis with the current engine.
- The function name is the saved analysis name. Existing project annotations and manual declarations remain available through `ghost_get_function` and `ghost_get_function_signature`.
- Only evidence captured at the current report revision and anchored to one of the selected function's actual instructions is included. Each returned record must also have its own live sharing decision. Notes and author labels are explicitly classified as unverified. The ordinary evidence tools provide separately shared historical revisions.
- The tool supports native functions with a unique address and a contiguous file-backed interval. Ambiguous or inconsistent mappings produce an error. Language functions, arbitrary process memory, imports without bodies, and operating-system execution are outside its scope.
- Responses use the server's existing byte limit and worker timeout. Source hash verification reads at most 128 MiB per invocation. Repeated paging repeats verification.

## Verification

```sh
node tests/function_context.mjs
node tests/function_context.mjs --http
```

The compatible SDK client checks actual production responses for an independently built ARM64 object under a temporary project registry. The HTTP case tests bearer authentication on loopback. Both transports exercise independent pagination, private project and evidence exclusion, byte disagreements and live withdrawals. A held SQLite writer lock prevents successful delivery from racing ahead of the test's committed record, project, offline and emergency withdrawals. The configuration neither enables remote access nor configures ChatGPT account permissions.

The retained schema-1 project report was also served with block-local output and explicit missing historical digest information. Thin ARM64 and x86-64 executables and both slices of a universal executable returned file offsets that matched their original instruction bytes. The 93 default tool definitions with writes enabled matched the captured 8.1 input and output schemas, descriptions and annotations.

For a small compiled object, 15 alternating pairs of warm local stdio requests took a median of 2.952 ms for six sequential existing calls and 0.838 ms for one compound call. Sample p90 was 3.710 ms and 1.142 ms respectively. The comparison checks matching output fields and includes client/server serialization. The existing calls also returned other fields. These measurements cover one fixture and one machine. [Timing harness](../tests/function_context_bench.mjs) · [Raw samples](../dist/v90/permissions/context-latency.json)
