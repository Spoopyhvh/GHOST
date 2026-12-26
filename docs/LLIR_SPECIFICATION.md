# Native scalar instruction evidence, revision 1

A function report with instructionEvidenceVersion 1 contains the architecture and an ordered ir array. Every row identifies its virtual address, absolute file offset, original bytes (lowercase hexadecimal in file order), basic block, decoded mnemonic, normalized operation, operands, results, observed flags and reachability. File offsets include the selected slice offset in universal binaries. Each operation belongs to one machine instruction. Several effects may share its address.

GhostCore validates sorted unique block starts with decoded instructions, nonempty in-bounds byte intervals and equality of the decoder byte string to the selected input slice before dataflow. An invalid partition or byte range yields partial status. An unsupported relocation or operation is opaque and retains its original evidence. An opaque row has no claimed value width. Integer operands beginning with a hash are immediate bit-vector values. Register operands are normalized to the current carrier projection. Width-changing operations encode source narrowing in their opcode or effect. The instruction evidence schema is independent of the proof revision and the semantic report format.

Logical shifts act on an unsigned operand of the operation width before arithmetic. ARM extended-register arithmetic truncates to 32 bits, applies signed or unsigned extension, then shifts. Byte/word MOVZX reads the encoded source lane before zero extension. Detailed effects for supported condition producers name comparison values; the format does not represent every architectural flag at every point. Refer to the function's scope for its return projection. Floating-point state, most SIMD effects, general memory, fault delivery and unconstrained calls remain open.

[Decoder and effects](../Sources/GhostCore/ScalarIR.hpp) · [Byte validation and dataflow](../Sources/GhostCore/Semantics.mm)

## Scalar returns and register effects

The scalar return expression names the primary integer result. GHOST checks the last write to x1 on Apple ARM64 and Microsoft ARM64 (PE32+) and to rdx on System V x86-64 on every reachable path to a return. Windows ARM64 argument passing and register preservation remain unknown. A write to a narrower alias counts. The check walks backward from each return through predecessor blocks, stopping each path at its first write. It ignores unreachable blocks and paths with no write. An assignment must name the same register at the same instruction address. If an otherwise complete model omits one, the function becomes partial. The diagnostic names the register and identifies the write. The best-effort body keeps the assignment and marks the affected return with a possible second result. That interpretation is inferred even if the arithmetic is exact.

This deliberately includes scratch writes whose values remain in the register at return. A scratch assignment already shown, an earlier overwritten value or an untouched incoming register does not by itself trigger the rule. A visible register value establishes neither a source type nor that any caller consumes it. Microsoft x64 has a different return convention.

Direct calls can supply stronger evidence. The bounded reader search follows decoded branches and direct transfers until use, overwrite or an unknown effect, including a subsequent direct callee's entry. It considers up to 32 references and 192 search steps per reference. A short straight-line leaf of at most 128 bytes can also have private register effects, including flags. On System V x86-64 this check covers volatile integer registers and definite flag producers. A whole-register zero idiom kills the previous value. An omitted observed result also makes the model partial. The inferred effects appear in `extraState` on the body and at evidenced call sites. An absent reader does not prove a value dead.

## Best-effort bodies

A function that is not fully modeled can have a best-effort body. A normal report leaves it out. `GhostCLI --best-effort` adds it to every such function as `semantic.bestEffort`, and `GhostCLI --function 0xADDRESS` returns the same body for one function. The desktop app and `ghost_decompile` use the second form. It never changes `semantic.status`, which stays `partial` or `budget`, and it is not evidence: proof, execution, signature and type code accept only `modeled` functions.

Every line has a `confidence`:

| Label | Meaning |
| --- | --- |
| `modeled` | The line is an exact translation of the instruction, and so is everything it uses. |
| `inferred` | The same, provided that calls follow the platform convention or that a named import does not return. |
| `unverified` | The line, or something it uses, comes from an operation or a call that GHOST does not model. |

An `unverified` line also has `why`, one sentence that names its own operation or the nearest unknown value it depends on. Other lines never have it.

**The label describes the translation, not the value.** This definition changed. Before memory was modeled, a load was always `unverified` because its value was not known, and so was everything computed from it. An ordinary load is now `modeled` when its address is. The loaded value counts like a function input. A value that is known to come from an unmodeled operation or a call stays `unverified` when it is loaded back.

Ordinary loads and stores print as C accesses with their exact width and extension, such as `x0 = (uint32_t)*(int8_t *)(x1 - 1);`. Atomic, exclusive, acquire/release, segment-relative, 32-bit addressed and unsupported vector accesses stay intrinsics, whose names begin with `__`. An x86 operation with a memory operand prints as separate steps through the variable `mem`.

Integer multiplication and division print as exact C. A high half uses `uint128_t` or `int128_t`. ARM64 division by zero gives 0. x86-64 division raises an error when the divisor is zero or the quotient does not fit, which prints as `raise_divide_error()` before the division. Flags that the architecture leaves undefined are unknown.

A condition prints as a comparison of `cmp_l` and `cmp_r` when one kind of comparison reaches it on every path. Otherwise it tests bits of `flags`, if every instruction that reaches it sets those bits exactly. `flags` then holds only the flags that some line reads, the others are 0: on ARM64 N, Z, C and V in bits 3 to 0, on x86-64 CF, ZF, SF and OF in bits 0, 6, 7 and 11. In all other cases the condition is `__cond_...(flags)` and unverified. An 8- or 16-bit x86-64 register write prints with the bits of the register that it keeps.

A call lists its arguments with the evidence for each, `likely` or `possible`. A register counts when it was set for the call, or when it still holds an entry value that the function uses itself, or that the called function reads. For a direct call the register search visits at most 64 work items. It follows both successors of a decoded conditional branch. Each path carries the integer inputs still untouched at that point. At a join, a value survives if it arrives unchanged on at least one path. A read on such a path counts as `possible`. A write kills that input on the current path. A save by PUSH or a self-clearing operation gives no read evidence. The walk stops at unknown effects and unresolved transfers. It can continue into a resolved direct callee up to three calls deeper, without resuming in the caller. A missing read is inconclusive.

Stack offsets and indirect-result addresses use a separate common-path analysis. An argument on the stack prints as the slot it is read from, such as `*(uint64_t *)(rsp + 8) /* likely, on the stack */`. It counts when a store to that slot reaches the call and the function never loads the slot. On Apple ARM64 variable arguments use the stack before the registers are full. Packed arguments can include natural alignment padding before a two- or four-byte store. On System V x86-64 a direct callee that uses the first stack slot can receive a by-value aggregate while integer argument registers remain free. In that case, intact eight- or sixteen-byte stores at eight-byte offsets count as possible arguments. For known variadic format imports, a stored eight-byte slot that could also belong to a local object can count as possible when the fixed argument registers are present and, on System V x86-64, the integer bank is full. The line ends with `stack arguments may be missing` when a later slot could hold one or the stack pointer is not known. The same facts are in `call.stackArguments` and `call.stackArgumentsMayBeMissing`.

An address or indexed read in the incoming argument area can indicate an object of unknown extent. The offset is relative to entry SP on ARM64 and entry RSP + 8 on System V x86-64. Saved registers, the return address and local frame offsets below that boundary provide no such evidence. A System V variadic prologue that conditionally saves the vector bank can form an overflow pointer without consuming a stack argument. That address alone gives no new object evidence.

On System V x86-64 the caller can establish the bytes copied. The outgoing slots must start at offset zero, cover more than 16 bytes without gaps, and match consecutive eight- or sixteen-byte loads from a disjoint local range. The loads and stores must reach the call in one block without another memory operation or call and with at most eight other operations. The copy must cover the observed fixed displacements. GHOST marks these slots `possible` and `inferred`. This describes the bytes transferred, without establishing an aggregate type or the runtime bounds of an index.

An unresolved indexed input or incoming address without adequate slot evidence adds `stack arguments are missing` to the unverified call, sets `stackArgumentsMayBeMissing` and supplies `call.missingStackArguments` with the access address, reason and inferred confidence. Native replay reports `__missing_stack_arguments` as unsupported and refuses direct compilation. The older general warning alone does not establish a missing input.

A load from the frame can say more: `/* value stored at 0x1008 */`, with the same facts in `stack`. GHOST makes this claim only under these rules:

1. The offset from the entry stack pointer and the width match one earlier store, on every path, and nothing in between can have changed any of its bytes.
2. A store through an unknown pointer changes every slot once the address of any slot has escaped, because the size of the escaped object is not known. If the pointer could come from the stack, it changes all slots.
3. An address escapes when it is stored, is in a register other than the stack and frame pointer at a call, is used by an unmodeled operation, or merges with an unknown value.
4. After a call the claim is `inferred`. Memory below the stack pointer, possible stack arguments and the 32-byte Microsoft x64 shadow space are unknown.
5. A slot that holds the entry value of a saved register is not part of a program object, so another slot's escaped address does not reach it. This is `inferred`. It does not apply if the address of that slot itself escapes.

Globals and memory of the caller are always read anew.

### Vector operations in best-effort output

The C representation of vector_t is an unsigned 128-bit integer. Legacy register MOVAPS and MOVUPS copy all 128 bits. Register XORPS uses bitwise XOR across both halves, and self-XOR and ARM64 MOVI with a zero byte in all 16 lanes clear the register. Full ARM64 Q transfers and legacy MOVUPS and MOVAPS memory transfers use memcpy for 16 bytes per register. As with scalar memory accesses, this describes successful accesses only. MOVAPS requires a 16-byte aligned address and the text does not simulate alignment faults. Unsupported partial writes and wider registers retain their fallback behavior.

Legacy MOVDQA, MOVDQU, MOVAPD and MOVUPD use the same full-width transfer rules. MOVDQA and MOVAPD require 16-byte alignment for memory operands. Register PXOR, XORPD and ARM64 EOR on 16 byte lanes use the same bitwise XOR rule, including clearing the destination when both sources are identical.

ARM64 supports scalar SIMD loads and stores, selected paired transfers, raw FMOV transfers, indexed lane moves, MOVI, DUP and logical operations. An indexed write preserves the other lanes. A scalar write or short vector write clears the remaining bits. Legacy x86 MOVSS and MOVSD register moves preserve the upper lanes of the destination while their memory loads clear them. Both architectures use `memcpy` for these memory transfers, including unaligned addresses.

Supported legacy XMM operations also include bitwise operations, shuffles, extraction, unpacking, immediate shifts and selected packed integer arithmetic. Each result lane is truncated separately. Best-effort SIMD expressions operate on raw register bits. They do not imply a floating-point type or a recovered source signature.

### Best-effort transfers

Apple's stack probe, `____chkstk_darwin`, has its own convention. A call to it takes the frame size in `x9` or `rax` and keeps every other register except `x16`, `x17`, `x30` and the flags. This is inferred from the import name.

A direct Mach-O branch between linker-recorded function starts can be an inferred tail call when the entry block only prepares integer argument registers and optionally saves and restores the x86-64 frame pointer. The line remains unverified. Its call object adds tail and target. The return expression assumes an integer result. Unchanged integer arguments are possible forwards. Stack and vector arguments may be missing.

A direct Mach-O jump to another recorded start or a named import stub can also be an inferred tail call after a frame restore. The first pass tracks the stack and saved registers with the jump unresolved. It requires the entry stack offset, a traced reload of the ARM64 link register or x86-64 frame pointer, and entry values for the preserved registers. Stack conflicts and detected writes to the x86-64 return slot on any path to the jump disqualify the transfer. A conditional exit can bypass frame setup if every path reaching it uses only registers, has no opaque effects and preserves the caller's stack and saved registers. A frameless ARM64 leaf may also qualify when neither the stack nor the link register is mentioned, the preserved registers are intact and there are no opaque operations. A second pass lowers accepted jumps as terminal calls. The call stays unverified, including its return type and possible forwarded arguments.

ARM64 scalar `clz` prints a guarded `__builtin_clz` or `__builtin_clzll` and returns the operand width for zero. An x86-64 register `bsr` immediately followed by `xor` can use the same builtins because the XOR overwrites the flags. That line stays unverified. A zero input leaves the destination undefined, so `__builtin_trap()` refuses replay on that path.

A line with IR `leave.trap` and text `__trap();` stops execution on that path. The trap cause, signal delivery and subsequent system behavior remain unverified. The native comparison executes a terminal trap and counts reaching it as a failed replacement.

ARM64 best-effort code can represent a little-endian ST1 of lane zero with register post-indexing. The byte copy uses the original address. A separate add advances the base register.

For a direct Apple ARM64 call, the caller may set x8 to an address in its current frame and the callee may store through the incoming x8 or an unmodified full-width copy. In that case the unverified call can show x8 as a possible argument and carry an inferred `indirectResult` record with the register and the store address. This is a separate register bank position reserved for an indirect result. It does not establish the returned type or size.

On Apple ARM64, the loader can identify a formatted I/O import with variadic parameters. When the fixed registers are present, full eight-byte integer slots stored consecutively at the outgoing stack pointer may still be possible arguments despite a dynamic frame access. Known local reloads and gaps still end the list.

When a call at the start of an Apple ARM64 join block can use the first stack argument and each predecessor stores the full slot, its stack-argument record may include `storedOnPaths`. This lists the distinct store addresses. The output reads the slot at the call with possible evidence.

Indirect dispatch lines retain the unknown jump. When the control-flow pass recovered a table, the line's switch object repeats its selector, default target and case mapping. Null targets are unresolved. A table does not establish that all possible destinations are known.

A best-effort x86-64 switch can carry `checkedDispatch` when all reachable indirect jumps in the function have complete guarded tables in read-only storage. Each index needs a full-width bound or a proven zero extension, including a matching narrow MOVZX on the fallthrough. No table can enter another dispatch below its guard. The switch uses the computed address and keeps an unverified default jump. The native replay adapter traps on an unexpected address.

ARM64 also supports this check for signed four-byte offsets loaded by LDRSW. The guarded sequence stores the selector, bounds it with SUBS and B.HI, then reloads the same slot for the table lookup. The base address, offset width, destination arithmetic and preserved guard flags must agree. Calls and edges based on candidate switches still cannot establish a signature or authorize proof or execution.

A linked Mach-O import stub can also identify a direct tail destination. The call metadata includes the loader's import name. Imports inferred never to return have no return expression. Other wrappers still assume an integer result, which does not establish the imported function's source signature. Register-only ARM64 MUL and two-operand x86-64 IMUL are accepted when every operand is an integer argument register. An implicit product, saved-register write or unresolved relocation does not qualify.
