# Native type constraints

Compact MCP clients can retrieve local scalar type evidence with the existing `ghost_evidence` tool. Supply an approved project and a reference such as `types:0x0` using the function's actual start address. The evidence uses the selected saved report. Each page carries the function address, total row count and next offset. When a response budget shortens a page, the next offset points to the first omitted definition.

## What the evidence describes

Each row describes one modeled SSA definition. Its identifier and instruction address link to the corresponding `ssa:` and `ins:` evidence. Input and phi rows identify the function entry or block join. They have no instruction-operation width. Carrier width is the bit width of the saved SSA storage. A projected 32-bit carrier can represent part of a wider architectural register. Operation width records the width of the defining computation when available. A 32-bit operation can therefore define a 64-bit carrier.

A direct arithmetic right shift or sign extension supplies a signed-use constraint on its value operand. A logical right shift or zero extension supplies an unsigned-use constraint. The widening multiply-add and multiply-subtract families supply unsigned-use constraints on their two 32-bit multiplicands. Shift counts and accumulators have separate roles and receive no such constraint from those operations. Each interpretation retains a witness SSA consumer, address and interpreted width. The response includes the first witness for each distinct interpretation and width. Other uses remain available in the SSA evidence.

Both signed and unsigned uses of the same definition yield a mixed interpretation. This can be intentional machine behavior. Neither use establishes a source declaration. An unconstrained definition remains unknown. Functions lacking complete scalar SSA, ambiguous identifiers, and missing referenced definitions receive an unavailable result. Reads operate on the existing authorized report and carry no formal certificate.

## Verification and limits

`node tests/titan_types.mjs` compiles an ARM64 assembly fixture, analyzes it through GhostCLI, imports it into a disposable project and retrieves the results over Compact MCP. The checks cover a 64-bit storage carrier with separate signed and unsigned 32-bit uses, exact consumer witnesses, unknown interpretations, partial functions, malformed references, duplicate IDs, one-row paging and budget-limited paging over 81 definitions. The integration test also checks the eight-tool Compact catalog.

This slice has no measured source-type accuracy on a real-world corpus. It supplies local evidence for selected integer uses. Structure inference, interprocedural constraint solving, user type overrides, and source-level type reconstruction remain open.

## Call-site evidence for integer signatures

Request `signature:<function-start>` through Compact `ghost_evidence`. Each callee row identifies an integer ABI carrier, its entry SSA definition, and a direct use in a reachable modeled instruction. Each caller row identifies a reachable direct call to the exact function start, its containing block and the most recent supported writes to integer argument registers in that block. At a call, for example, `writtenBits: 32` for `x0` identifies an architectural W-register write. It does not establish a 32-bit source parameter. The existing function summary gives observed entry inputs and the scalar return projection. This evidence view adds instruction-address witnesses on both sides of a direct call.

The analysis checks the architecture, object format and recorded ABI hint before selecting Apple ARM64, System V AMD64 or Microsoft x64 integer register locations. Within a block, reported writes must appear in both the decoder's register-write list and the instruction IR. The IR's bytes, mnemonic and file offset must match the saved decoded row. The backwards walk stops at calls and other control transfers, uncertain writes, missing or discontinuous instruction evidence, and block entry. A bounded request examines the first 256 incoming call references and at most 64 preceding instructions per site. The result reports how many incoming references exceeded that limit. Omitted writes carry no implication about predecessor blocks or the caller's source arguments.

Source arity and variadic status are always unknown in this view. The witnesses do not recover floating-point arguments, stack arguments, aggregate returns, source declarations, indirect-call targets or recursive constraints. They carry no proof certificate. The integration fixture compiles two linked Mach-O executables, checks available entry uses and six direct call sites across ARM64 and x86-64, and retrieves the same rows over Compact MCP one row per page. ELF and PE ABI mappings have no linked-binary fixture in this check. [Implementation](../Sources/GhostIntelligence/signatures.mjs) · [Compact wire regression](../tests/titan_signatures.mjs)

## Editing saved declarations

In a saved native project, select an instruction and choose **Edit declaration…** beside the containing function's name. The editor opens the function's existing signature or a selected modeled SSA register/stack-slot assignment. The local scalar type picker accepts the two types supported by the note store, `int32_t` and `uint32_t`. Signatures are analyst-authored display text with the existing 256-character limit and character validation. Each save writes one function-scoped note at the captured function start. Undo Project Annotation and Redo Project Annotation use the existing transactional project history.

The Pseudocode tab lists the function's saved signature and assigned types under **Analyst declarations**. The engine's reconstruction and proof observations retain their own provenance. There is no ABI reanalysis based on a user type. The storage regression checks that three edits survive interleaved invalid requests, three undo and redo operations restore the expected values, and the original function evidence remains identical. [Declaration storage regression](../tests/titan_declarations.mjs)
