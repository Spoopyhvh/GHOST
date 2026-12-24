# Inspecting possible pointer arguments

Use the address of a function start from the native report.

```sh
dist/GhostCLI sample --types 0x100001000
```

The standalone report covers ARM64 and x86-64 with a recognized calling convention. A successful analysis returns an array of candidates. An empty array means no argument met the evidence threshold. An unavailable analysis includes a reason. Invalid addresses return an error.

Each candidate identifies the original integer argument register and its zero-based position in the calling convention's integer register list. A hidden argument or a mixed signature can make this position differ from the source parameter number.

For example, a 4-byte read at offset 4 and an 8-byte write at offset 16 through the first argument produce two fields. The expression `arg0->field_10` names the latter using a hexadecimal suffix. Each field includes its decimal byte offset, width in bytes, and the address and direction of each observed access. Names and expressions are display hints. Access widths alone cannot establish source declarations, signedness, alignment or object size.

## Evidence and limits

The analysis follows reachable, typed memory operations to the argument value at entry. It follows full-width register copies and confirmed 8-byte stack reloads. It stops at arithmetic, ambiguous joins, unknown writes and loads without a confirmed stored value. Indexed or negative offsets, conflicting widths and overlapping ranges disqualify the candidate. At least two distinct non-overlapping offsets must remain.

A buffer or array can look like a record. Access width can also reflect compiler optimizations. All candidates are inferred. The report does not alter standard decompilation or participate in execution, proofs or binary matching.

Run `python3 tests/type_recovery.py` with GHOST_TEST_CLI set to the built CLI. The fixtures cover both architectures and compare recovered offsets against a compiled C record with static layout assertions.

## Reading field expressions

The same request includes the function's pseudocode in `bestEffort.lines`. To print only inferred accesses with their evidence, run

```sh
dist/GhostCLI sample --types 0x100001000 |
  jq -r '.bestEffort.lines[] | select(.field) | [.address, .original.text, .text] | @tsv'
```

For example, `*(uint64_t *)(x0 + 16) = x1;` may appear as `arg0->field_10 = x1;`. The name refers to the entry argument even if the access uses a copy of that pointer. The field object gives the original register, offset and width. The original row retains its own confidence and address. The replacement is labeled inferred or, if its source was unverified, unverified. Two accesses from a paired instruction can have the same address.

Scalar fields use unsigned storage unless the observed extending loads consistently sign-extend. Signed loads explicitly cast the field before extending it. Full vector transfers retain their memcpy form to avoid introducing alignment assumptions. The field syntax is pseudocode and requires a matching declaration to compile.

## Signedness and argument roles

Each field access records its extension as `sign`, `zero` or `none`. A field with sign extension and no zero extension gets a signed integer declaration. Zero extension suggests unsigned use. Both together give `mixed`, and neither gives `unknown`. Mixed and unknown fields retain unsigned storage. A conversion at a use site can differ from the field's source type.

The optional `signature.suggestedPrototype` gives a second spelling of an existing prototype. It describes records as input, output or both according to observed loads and stores. These names describe local use only. The positional prototype and pseudocode keep their original argument names.

```sh
dist/GhostCLI sample --types 0x100001000 |
  jq '{suggestion: .signature.suggestedPrototype, calls: .parameterHints, declarations: .referencedDeclarations}'
```

The parameterHints array tracks full-width forwarded arguments at direct calls. Each source records the call address, destination and callee register position. Local destinations must have recorded function starts. For a local record parameter, the report includes the inferred declaration from the callee. Named Mach-O import stubs for memcpy, memmove, memset, strlen, malloc and free can suggest roles such as destination, byteCount or allocation. These depend on conventional library behavior and can be wrong for interposed symbols. Include stddef.h for size_t.

The analysis stops after one call edge. It skips indirect, recursive and unresolved transfers. At most 16 distinct local callees are analyzed. If this budget is exceeded, calleeLimitReached is true and no cross-function choice is made. Conflicting types or roles also leave the suggestion null, preserving the individual sources. A local layout takes precedence over a callee hint. The suggested prototype is an alternative to the positional one. Do not compile both declarations of the same function together.

Run `python3 tests/type_hints.py` for signed and mixed loads, argument forwarding, conflicts and fallback cases.

## Structure declarations and candidate signatures

To print the inferred declarations and the prototype or its blockers, use the function's actual start address in this command.

```sh
dist/GhostCLI sample --types 0x100001000 |
  jq -r '.candidates[].declaration, (.signature.prototype // .signature.blockers[])'
```

A record with 4-byte, 8-byte and 2-byte accesses might produce this C view.

```c
#include <stdint.h>
struct ghost_100001000_arg1 {
    uint32_t field_0;
    uint8_t gap_4[4];
    uint64_t field_8;
    uint16_t field_10;
} __attribute__((packed));
uint64_t ghost_100001000(uint64_t arg0, struct ghost_100001000_arg1 *arg1);
```

The packed attribute and explicit byte gaps preserve observed offsets under Clang. A gap may contain fields the function never uses. A 16-byte access becomes a byte array. The minimumBytes value ends at the last byte accessed. The original structure may have stricter alignment, additional fields or trailing padding. Do not use this layout as an array stride.

The signature lists observed integer register inputs in convention order. Each parameter includes its readAt instruction addresses. Pointer parameters reference the generated records. Other inputs and the result use 64-bit unsigned placeholders for the integer registers. The original source may have used narrower integers, signed types, pointers, or a void return. The generated name uses the function address to avoid guessing a source name.

A null prototype preserves the available evidence without filling gaps. Blockers include missing integer inputs, skipped register positions, observed vector inputs, no ordinary return, or an unchanged or unverified result register. Stack arguments, variadic calls, hidden parameters and complete return semantics remain unresolved. A prototype is an analysis aid and should not be used to invoke the binary.

Run `python3 tests/type_signatures.py` to compile the declarations and exercise the reconstructed C body against the original function on both architectures.

## Combined readable preview

On the integration/typed-readable branch, the CLI also runs the readable pass on the field view. Use this command to print the result.

```sh
dist/GhostCLI sample --types 0x100001000 |
  jq -r '.bestEffort.readable.lines[].text'
```

Follow a readable line's zero-based `from` indices into `bestEffort.lines`. A field line there carries its original instruction and text in `original`. The separate `--readable` option still starts from ordinary best-effort output. This preview uses the milestone 3 readable pass from `eab5454`. It can recover conditionals, loops, `break` and `continue` before binding field and local names.

### Named pseudocode

When a suggested signature is available, `bestEffort.typedReadable` binds the readable body to its parameter names. Print the declarations, signature and body together with this command.

```sh
dist/GhostCLI sample --types 0x100001000 |
  jq -r '.bestEffort.typedReadable |
    if .status == "available" then
      .declarations[], (.prototype | sub(";$"; " {")), (.lines[] | "  " + .text), "}"
    else .reason // "No typed body" end'
```

For example, a store through the second parameter can become `inOutRecord->field_0 = (uint32_t)(arg0Value);`. Register initializers use parameter names and convert pointers through `uintptr_t`. A register with multiple visible definitions keeps its register name. The view preserves the positional readable view's evidence indices, hidden lines and stack names. Rewritten lines are at best inferred.

The view stays unavailable when the signature is missing, a field cannot be matched, or a suggested `int` parameter could lose the upper register bits. The positional `bestEffort.readable` remains available independently. This is pseudocode. Some functions still require stack inputs, vector types or stand-ins for unsupported operations.

### Local names

The typed view includes a `localNames` object mapping each renamed register or temporary to its display name. For example, after loading two fields, `return x8 + x9;` can become `return inOutRecord_field_8 + inOutRecord_field_10;`. The suffixes are hexadecimal byte offsets. Parameter copies use names such as `arg0Value` and `inputRecordAddress`.

Names come from a single visible parameter initializer or direct field load before the first control-flow split. The pass checks the entire body for reassignments and skips ambiguous definitions, name collisions and unverified operations other than calls. It preserves comments and evidence links. Use `bestEffort.readable` to see the original register spellings.

Across calls, every call must list the register in `call.kept`. A direct copy of an incoming pointer may then appear as `inputRecordAddressCopy`. Registers in the call text keep their original names, and the call retains its unverified label and comments.

A simple `do` loop can use `loopIndex` when a local starts at zero immediately before the loop, increases by one immediately before its closing test, and appears on the left of the test’s less-than comparison. Other strides, nested control flow and additional writes prevent that name.

### Reused registers

When a temporary holds several record fields in succession, the typed view can give each load its own name. For example, two checks that used the same register can appear as follows.

```c
uint64_t inputRecord_field_40, inputRecord_field_48;
inputRecord_field_40 = inputRecord->field_40;
if (inputRecord_field_40 == 0) goto block_10;
inputRecord_field_48 = inputRecord->field_48;
if (inputRecord_field_48 == 0) goto block_10;
```

The pass follows branches and loop edges. Each read must have exactly one possible defining load. If two loads can reach the same read, the register keeps its original spelling throughout. The pass only splits uninitialized 64-bit temporaries written by direct scalar field loads. It skips bodies with calls, indirect jumps or unverified lines.

`bestEffort.typedReadable.splitLocals` maps each split register to a list of entries. Each entry gives the display `name`, the zero-based `definition` line and the list of `uses` in `typedReadable.lines`. Follow those lines' `from` indices for the original evidence. Grouped declarations keep line numbers stable. The one-to-one `localNames` mapping stays separate.

### Desktop and MCP

In the Pseudocode tab of a partial ARM64 or x86-64 function, select **Typed**. GHOST requests the typed body on demand and caches it separately from Best effort and Readable. The declarations and signature appear above the body and are included in labeled copies and exports. Select a line to see its sources. If no supported signature is available, switch to Readable or Best effort.

For an approved project, call `ghost_decompile` with `typed: true`. The flag takes precedence over `readable` and implies `bestEffort`. Each available page has `bestEffort.style` set to `typed`, plus `prototype`, `declarations` and paged `lines`. The outer `declarations` still contains the user's project notes. The `from` indices refer to the field-aware `bestEffort.lines` returned by `GhostCLI FILE --types ADDRESS`. The engine includes the function bounds and boundary revision so the same project checks apply to typed requests. Missing type evidence returns an unavailable reason. Neither interface saves inferred declarations to the project.
