# Native type constraints

Compact MCP clients can retrieve local scalar type evidence with the existing `ghost_evidence` tool. Supply an approved project and a reference such as `types:0x0` using the function's actual start address. The evidence uses the selected saved report. Each page carries the function address, total row count and next offset. When a response budget shortens a page, the next offset points to the first omitted definition.

## What the evidence describes

Each row describes one modeled SSA definition. Its identifier and instruction address link to the corresponding `ssa:` and `ins:` evidence. Input and phi rows identify the function entry or block join. They have no instruction-operation width. Carrier width is the bit width of the saved SSA storage. A projected 32-bit carrier can represent part of a wider architectural register. Operation width records the width of the defining computation when available. A 32-bit operation can therefore define a 64-bit carrier.

A direct arithmetic right shift or sign extension supplies a signed-use constraint on its value operand. A logical right shift or zero extension supplies an unsigned-use constraint. The widening multiply-add and multiply-subtract families supply unsigned-use constraints on their two 32-bit multiplicands. Shift counts and accumulators have separate roles and receive no such constraint from those operations. Each interpretation retains a witness SSA consumer, address and interpreted width. The response includes the first witness for each distinct interpretation and width. Other uses remain available in the SSA evidence.

Both signed and unsigned uses of the same definition yield a mixed interpretation. This can be intentional machine behavior. Neither use establishes a source declaration. An unconstrained definition remains unknown. Functions lacking complete scalar SSA, ambiguous identifiers, and missing referenced definitions receive an unavailable result. Reads operate on the existing authorized report and carry no formal certificate.

## Verification and limits

`node tests/titan_types.mjs` compiles an ARM64 assembly fixture, analyzes it through GhostCLI, imports it into a disposable project and retrieves the results over Compact MCP. The checks cover a 64-bit storage carrier with separate signed and unsigned 32-bit uses, exact consumer witnesses, unknown interpretations, partial functions, malformed references, duplicate IDs, one-row paging and budget-limited paging over 81 definitions. The integration test also checks the eight-tool Compact catalog.

This slice has no measured source-type accuracy on a real-world corpus. It supplies local evidence for selected integer uses. Structure inference, interprocedural constraint solving, user type overrides, and source-level type reconstruction remain open.
