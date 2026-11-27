# Static language analysis

GHOST supports native files, Lua, JavaScript source, and WebAssembly modules. The desktop detects supported extensions, or select the analysis mode in Settings. Headless analysis uses the desired mode explicitly.

~~~sh
dist/GhostCLI fixtures/javascript.js javascript
clang --target=wasm32 -O2 -c fixtures/wasm_lab.c -o /tmp/ghost-lab.wasm
dist/GhostCLI /tmp/ghost-lab.wasm wasm
dist/ghost-project save fixtures/javascript.js javascript
~~~

GhostJavaScript uses Acorn to parse UTF-8 source. Its flat syntax tree retains byte ranges and source coordinates. It records simple lexical declarations and references. Complex patterns and dynamic scope can leave references unresolved. It folds bounded literal arithmetic, equality and string concatenation with source provenance and reparses the result. The analyzer does not evaluate JavaScript or fold dynamic expressions. The comparison harness executes only its self-authored fixture and its vetted transformed copy. [Acorn](https://github.com/acornjs/acorn)

GhostWASM reads module version 1, sections, imports, signatures, supported instructions, and structured control flow. It labels unsupported encodings and produces typed pseudocode for a small straight-line subset. Imported modules are parsed without instantiation. [Wasm subsystem guide](Sources/GhostWASM/README.md)

The shared language helper uses Node permission mode with filesystem reads restricted to the installed resources and explicitly selected input, and with outbound networking, writes and subprocesses unavailable. GhostMCP reads approved saved reports and offers paged language information, function lists and evidence. Python, JVM, CIL and DEX remain open.
