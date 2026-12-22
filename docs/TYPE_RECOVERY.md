# Inspecting possible pointer arguments

Use the address of a function start from the native report.

```sh
dist/GhostCLI sample --types 0x100001000
```

The standalone report covers ARM64 and x86-64 with a recognized calling convention. A successful analysis returns an array of candidates. An empty array means no argument met the evidence threshold. An unavailable analysis includes a reason. Invalid addresses return an error.

Each candidate identifies the original integer argument register and its zero-based position in the calling convention's integer register list. A hidden argument or a mixed signature can make this position differ from the source parameter number.

For example, a 4-byte read at offset 4 and an 8-byte write at offset 16 through the first argument produce two fields. The expression `arg0->field_10` names the latter using a hexadecimal suffix. Each field includes its decimal byte offset, width in bytes, and the address and direction of each observed access. Names and expressions are display hints. No declaration, signedness, alignment or object size is implied.

## Evidence and limits

The analysis follows reachable, typed memory operations to the argument value at entry. It follows full-width register copies and confirmed 8-byte stack reloads. It stops at arithmetic, ambiguous joins, unknown writes and loads without a confirmed stored value. Indexed or negative offsets, conflicting widths and overlapping ranges disqualify the candidate. At least two distinct non-overlapping offsets must remain.

A buffer or array can look like a record. Access width can also reflect compiler optimizations. All candidates are inferred. The report does not alter standard decompilation or participate in execution, proofs or signatures.

Run `python3 tests/type_recovery.py` with GHOST_TEST_CLI set to the built CLI. The fixtures cover both architectures and compare recovered offsets against a compiled C record with static layout assertions.

## Reading field expressions

The same request includes the function's pseudocode in `bestEffort.lines`. To print only inferred accesses with their evidence, run

```sh
dist/GhostCLI sample --types 0x100001000 |
  jq -r '.bestEffort.lines[] | select(.field) | [.address, .original.text, .text] | @tsv'
```

For example, `*(uint64_t *)(x0 + 16) = x1;` may appear as `arg0->field_10 = x1;`. The name refers to the entry argument even if the access uses a copy of that pointer. The field object gives the original register, offset and width. The original row retains its own confidence and address. The replacement is labeled inferred or, if its source was unverified, unverified. Two accesses from a paired instruction can have the same address.

Scalar fields represent unsigned storage of the indicated width. Signed loads explicitly cast the field before extending it. Full vector transfers retain their memcpy form to avoid introducing alignment assumptions. The field syntax is pseudocode and requires a matching declaration to compile.

## Combined readable preview

On the integration/typed-readable branch, the CLI also runs the readable pass on the field view. Use this command to print the result.

```sh
dist/GhostCLI sample --types 0x100001000 |
  jq -r '.bestEffort.readable.lines[].text'
```

Follow a readable line's zero-based `from` indices into `bestEffort.lines`. A field line there carries its original instruction and text in `original`. The separate `--readable` option still starts from ordinary best-effort output. This preview uses the committed milestone 1 readable pass.
