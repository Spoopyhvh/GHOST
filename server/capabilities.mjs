export function engineCapabilities() {
  return {
    release: "7.0.0",
    nativeFormats: ["Mach-O 64", "FAT Mach-O", "ELF64", "PE32", "PE32+", "Raw"],
    architectures: [
      { name: "arm64", coverage: "bounded scalar lift and decoding" },
      { name: "x86_64", coverage: "bounded scalar lift and decoding" },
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
      { name: "JVM class", coverage: "Class versions 52.0 and 61.0, static bytecode and CFG" },
    ],
    execution:
      "Local fixed Unicorn arithmetic fixtures only. Image planning is static.",
    proof:
      "Z3 scalar expressions and finite authored arrays with explicit assumptions",
    provenance: "Capabilities of this GhostCore and GhostMCP build",
  };
}
