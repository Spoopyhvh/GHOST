# GHOST compact results

Every result is one JSON text block with `format: "ghost-compact/1"`.

## Common fields
- `rev`: analysis revision `r:<project prefix>:<report revision>:<engine>`. Pass it as `rev` to `ghost_evidence` to detect stale references.
- `digest`: digest of the whole result. Per-function blocks carry `d`. Pass either in `known` later.
- `detail` and `size` (`bytes`, `budget`, `estTokens` = bytes / 4, an estimate).
- `truncated: true`: a list was shortened to fit the budget. Shortened lists end with `{"omitted": N, "ref": "..."}`. Essential findings, warnings and limitations are never removed.
- `legend`: shared long texts. `unsup` and `limits` refer to legend codes `L1`, `L2`, ...
- `keys`: column order for compact row arrays.

## Evidence categories in `ghost_analyze`
| field | meaning |
|---|---|
| `engine` | direct GhostCore observations |
| `heur` | heuristic findings (for example, function start from a symbol) |
| `notes` | user annotations `[address, kind, text]` |
| `ev` | shared evidence records: GhostCore observation plus an unverified analyst note |
| `unsup` | unsupported or out-of-model regions `[legend, count, sites]` |
| `sig.projection` | what the reconstruction describes of the return value. "low 32 bits ... reconstructed" says nothing about the upper bits |
| `pseudoKind` | `modeled` (whole-function model) or `block-local` (partial) |

## References for `ghost_evidence`
`fn:0x10` function summary, `ins:0x10-0x3c` instructions with bytes and file offsets, `bytes:0x10-0x20` original approved bytes (≤4096), `ir:` IR, `ssa:0x10`, `cfg:0x10`, `blk:0x18`, `pseudo:0x10`, `diag:0x10`, `xref:0x10`, `lua:f2`, `luacfg:f2`, `luaconst:f2`, `luaop:f2`, `src:L3-L9`, `ev:<uuid>`, `inv:<uuid>`, `proof:0xA:0xB` (re-runs the formal comparison; pass `other` for a second project). Large results page with `offset` and `limit`.

References name evidence inside the project you pass. They are not credentials: GHOST re-checks approval and sharing on every request.

## Formal results
`ghost_compare` returns `formal.status`: `not-requested`, `proven-equivalent`, `proven-different` (with `counterexample`), `inconclusive` or `unsupported`. Proofs are never cached. Each one re-lifts the approved original bytes.
