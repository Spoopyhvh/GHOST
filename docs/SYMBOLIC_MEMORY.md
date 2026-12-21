# GhostProof finite-array model

GhostProof compares the observations of two authored data transformations with Z3. Input arrays are finite, independently named objects whose initial cells are symbolic. A scalar input, a cell value and an index all use the specification's selected bit width. Indices are unsigned. Arithmetic wraps at that width.

The engine first checks whether the assumptions admit an input. It then checks every load, store and alias query for a possible invalid index. A satisfiable bounds violation returns an inconclusive report with a concrete example. A separate interpreter replays inequality witnesses before the engine reports a difference. A timed-out or otherwise unresolved solver query stays inconclusive.

The bound is four arrays with at most 32 cells each, 64 observable output cells in total, eight scalar inputs, eight assumptions, eight alias queries, 384 expression nodes and 20 levels of nesting. Individual Z3 checks have a 175 ms timeout and a resource limit of 200,000 solver units. Solver resource limits may return an inconclusive result even for a small input.

## Specification

~~~json
{
  "width": 8,
  "inputs": ["i", "v"],
  "arrays": {"samples": 4},
  "assume": [["in-bounds", "samples", "i"]],
  "left": {
    "value": ["load", ["store", "samples", "i", "v"], "i"],
    "memory": {"out": ["store", "samples", "i", "v"]}
  },
  "right": {
    "value": "v",
    "memory": {"out": ["store", "samples", "i", "v"]}
  },
  "aliases": [
    {"left": {"object": "samples", "index": "i"},
     "right": {"object": "samples", "index": "0x0"}}
  ]
}
~~~

- Choosing width 8, 16, 32 or 64 sets all scalar types. Constants use hexadecimal strings to preserve 64-bit precision.
- Both sides must expose the same output ports. Either side may omit a scalar value if both omit it. Each memory output compares every valid cell of the associated finite object.
- Scalar expressions support named inputs, constants, load, wrapping arithmetic, bitwise operations and shifts. The signs of signed comparisons and arithmetic right shifts follow two's-complement interpretation.
- Array expressions support named objects, functional store, fill and conditional selection. Store returns a new object value with one changed cell. Fill takes the name of an array to specify its length and a value to assign to every cell.
- Predicates include equality, signed and unsigned order, negation, both, either and in-bounds. Assumptions are pure predicates that can refer to indices and object lengths. They cannot read or write memory. Boolean both and either are eager. The ite form evaluates only its chosen branch, and its bounds obligations are guarded by the branch condition.
- Alias queries specify two named object/index pairs. Within one object, an alias report is disjoint, must-alias, may-alias or unknown under the stated assumptions. Distinct object names represent separate allocations. This result has no implication for pointers outside the specification.

The result concerns only these finite objects and explicit observations. It does not reconstruct native addresses, memory layouts, side effects or symbolic paths from loaded software. [Z3 array theory](https://microsoft.github.io/z3guide/docs/theories/Arrays/)

## Verification

Run **node tests/memory-proof.mjs**. The tests cover disjoint and overlapping writes, exact 64-bit outcomes, a guard that makes a symbolic access safe, missing bounds, incompatible types and shapes, and contradictory assumptions. The overlapping-write test independently reconstructs the witness using direct array writes. [Disjoint write specimen](../fixtures/proof/memory-disjoint.json)

Run **node tests/memory-proof-benchmark.mjs** to measure a cold proof, including solver initialization, and 20 warm calls in the same process. This is a small-fixture latency measurement.

## Native stack projections

ghost_proof_compare_functions reuses the sound subset of the native SSA pipeline. It now follows aligned four- and eight-byte leaf frame loads and stores through their reaching definitions. The returned evidence lists both functions' stack access sites by instruction address. Matching accesses use the same object in each function. Width overlaps and reads without an initialized reaching slot leave the native function partial.

The scalar return proof compares results under explicit positional ABI carrier correspondence and the closed leaf frame model. The finite-array comparison above remains a separate authored specification. The native path does not infer byte-level aliasing, pointer-derived heap arrays or external memory. [Independent native fixture checks](QUALITY_BENCHMARK.md)
