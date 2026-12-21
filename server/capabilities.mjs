export function engineCapabilities() {
  return {
    release: "10.0.0-dev.1",
    nativeFormats: ["Mach-O 64", "FAT Mach-O", "ELF64", "PE32", "PE32+", "Raw"],
    architectures: [
      { name: "arm64", coverage: "bounded integer and aligned stack-slot lift with decoding" },
      { name: "x86_64", coverage: "bounded integer and aligned stack-slot lift with decoding" },
      { name: "x86", coverage: "partial scalar lift and decoding" },
      { name: "arm", coverage: "raw decode and selected direct branches" },
      { name: "thumb", coverage: "raw decode and selected direct branches" },
      { name: "riscv32", coverage: "raw decode and selected direct branches" },
      {
        name: "riscv64",
        coverage: "raw/ELF64 decode and selected direct branches",
      },
    ],
    languages: [
      { name: "Lua", coverage: "Lua 5.1–5.4 and LuaJIT 2.x" },
      {
        name: "JavaScript",
        coverage: "Acorn static AST and selected literal folding",
      },
      { name: "WebAssembly", coverage: "static module version 1 subset" },
      { name: "Python", coverage: "CPython 3.9 and 3.11 stable .pyc readers" },
      { name: "Java archive", coverage: "JAR class inventory and member-scoped JVM method disassembly and Java-like pseudocode for methods without exception handlers" },
      { name: "JVM class", coverage: "Java 1.1–21 non-preview class files, record components, static bytecode, CFG and Java-like pseudocode for methods without exception handlers" },
    ],
    execution:
      "Local fixed Unicorn lab includes separately compiled, pinned Mach-O fixtures. General images are inspected statically.",
    proof:
      "Z3 scalar expressions, native closed leaf return projections with promoted slots, and finite authored arrays",
    provenance: "Capabilities of this GhostCore and GhostMCP build",
  };
}
