# Static language analysis

GHOST supports native files, Lua, JavaScript source, WebAssembly modules, CPython bytecode, and JVM class files. The desktop detects supported extensions, or select the analysis mode in Settings. Headless analysis uses the desired mode explicitly.

~~~sh
dist/GhostCLI fixtures/javascript.js javascript
clang --target=wasm32 -O2 -c fixtures/wasm_lab.c -o /tmp/ghost-lab.wasm
dist/GhostCLI /tmp/ghost-lab.wasm wasm
dist/ghost-project save fixtures/javascript.js javascript
~~~

GhostJavaScript uses Acorn to parse UTF-8 source. Its flat syntax tree retains byte ranges and source coordinates. It records simple lexical declarations and references. Complex patterns and dynamic scope can leave references unresolved. It folds bounded literal arithmetic, equality and string concatenation with source provenance and reparses the result. The analyzer does not evaluate JavaScript or fold dynamic expressions. The comparison harness executes only its self-authored fixture and its vetted transformed copy. [Acorn](https://github.com/acornjs/acorn)

GhostWASM reads module version 1, sections, imports, signatures, supported instructions, and structured control flow. It labels unsupported encodings and produces typed pseudocode for scalar calculations, nested conditionals, switch statements, value selection, loops, block exits and early returns. Imported modules are parsed without instantiation. [Wasm subsystem guide](Sources/GhostWASM/README.md)

The shared language helper uses Node permission mode with filesystem reads restricted to the installed resources and explicitly selected input, and with outbound networking, writes and subprocesses unavailable. GhostMCP reads approved saved reports and offers paged language information, function lists and evidence. CIL and Android DEX remain open.

## CPython and JVM readers

GhostPython accepts stable CPython 3.9 magic 3425 and 3.11 magic 3495 under PEP 552, with a 2 MiB input ceiling. It reads code objects, constants, closures, line tables, instructions and supported exception metadata. CPython 3.9 exception handling and straight-line stack reconstruction remain partial. The parser retains instruction and file offsets and diagnoses unsupported marshal tags, headers and operands.

GhostJVM accepts non-preview Java 8–21 class files (class versions 52.0–65.0) with a 2 MiB ceiling. It reads method descriptors, constant pools, annotations of source lines and local variables, instruction boundaries, switch targets, exception tables and possible exception edges. The Pseudocode tab recovers integer calculations, local variable updates, and a forward integer comparison with conditional returns or a shared continuation from methods in classes and JARs. Each translated statement links back to a bytecode offset. Stack-map verification and dynamic dispatch remain outside the reader's coverage. Open a JAR directly to search its class members and methods. For a standalone class, the CLI expects an explicit jvm mode because a class header shares its first four bytes with a universal Mach-O header.

Use GhostCLI's python or jvm mode, or the corresponding standalone GhostPython or GhostJVM launcher. GHOST recognizes .pyc and .class when opening a local file. Approve snapshots explicitly before using ghost_language_get_info, ghost_language_list_functions and ghost_language_get_records. The checked-in fixtures and oracles allow tests without Python 3.11 or a JDK. Live CPython and javap comparisons are recorded in the verification log.

In the desktop workspace, select a Python or WebAssembly function and open the Pseudocode tab to see its reconstructed body.

With the Full MCP profile, pass a `functionId` to `ghost_language_get_records` to page through `exception-handlers` for JVM methods and CPython 3.11 functions. JVM methods also expose `source-lines` and `local-variables` when the class file contains debug tables. The class-level `fields` view pages field declarations. On a Java record, `record-components` returns the components in declaration order. The same information appears in the desktop Record components tab. Offsets in the method tables are relative to the method’s bytecode. Each local’s scope runs from `start` up to, but excluding, `end`.
