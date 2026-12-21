# Eclipse evaluation contract

Before implementing source emission, define the supported holdout as closed, straight-line leaf prototypes from the owned evaluation source, with fixed parameters or varargs, copies, scalar literals, ordinary table operations, arithmetic, calls and returns. Evaluate nil holes, excess arguments, table mutation, runtime dispatch and repeated calls. Include an out-of-subset branch, loop and captured variable in the full corpus. Count original function definitions separately from compiled variants. Count refusals and report semantic execution checks independently.

Evaluate every .lua file in the test directory distributed with the pinned PUC Lua 5.1.5 release, compiled separately by the pinned stock compilers. Report prototype counts per compiler, not a sum presented as distinct functions. Exclude no files based on reconstruction outcome. Compilation or parser failures stay in the denominator at file level.

Next milestones cover validated cell binding and nested lexical scopes, reducible control-flow regions, and broader cross-module constraints. Each requires independent behavioral comparisons before expanding the supported observation model.

## Milestone review

Executable reconstruction, immutable captured bindings, selected forward regions and numeric loops now have independent runtime checks. Most real-world functions still decline. Next priorities from the observed corpus are shared mutable cells and general branch regions, followed by generic iteration and resource-bounded fixed-point module analysis. Require comparative real-world execution observations and richer decoder fuzzing before promoting the preview.
