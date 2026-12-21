# GHOST

[![Language tests](https://github.com/Spoopyhvh/GHOST/actions/workflows/languages.yml/badge.svg)](https://github.com/Spoopyhvh/GHOST/actions/workflows/languages.yml)

GHOST is a decompiler for macOS. Open a compiled program and read its instructions, control flow and recovered code, with each recovered line linked back to the bytes it came from. When GHOST can't recover something accurately, it says why instead of guessing.

It runs as a Mac app, a command-line tool and an MCP server, so an AI assistant can read the same analysis you approve.

> **Engineering preview.** The app needs an Apple Silicon Mac and isn't notarized. See the [known limitations](docs/KNOWN_LIMITATIONS.md).

## What it reads

| Input | What you get |
|---|---|
| Mach-O, ELF and PE | Disassembly, control flow and C-like pseudocode for supported functions |
| Java `.class` and `.jar` (Java 1.1–21) | Java-like pseudocode for methods without exception handlers |
| Lua 5.1–5.4 and LuaJIT | Source analysis, bytecode, and reconstructed Lua for supported functions |
| WebAssembly | Typed pseudocode with loops, branches and switches |
| Python `.pyc` (3.9 and 3.11) | Bytecode, control flow and simple straight-line code |
| JavaScript | Syntax tree, scopes and constant folding |

[Language details](docs/LANGUAGES.md) · [Native coverage](docs/DECOMPILER_COVERAGE_REPORT.md)

## Example

GHOST recovered this loop from a compiled Java class, where it had no source code to work from:

```java
while (l0 < l2.length && l2[l0] != 0 && (l2[l0] > 0 || l1 < 2)) {
  l1 = l1 + (l2[l0] <= 9 ? l2[l0] : 9);
  l0++;
}
return l1 * 10 + l0;
```

## Quick start

You need an Apple Silicon Mac, current Apple Command Line Tools, Python 3, Node.js 26 and npm.

```sh
git clone https://github.com/Spoopyhvh/GHOST.git
cd GHOST
scripts/build.sh
open dist/GHOST.app
```

Press **⌘O** and choose `fixtures/branches-arm64`, then select `_tally` to see a loop. From the command line:

```sh
dist/GhostCLI fixtures/branches-arm64
dist/GhostCLI fixtures/jvm/example.jar
```

[Full guide](docs/USAGE.md) · [Connect an AI assistant](docs/MCP_SETUP.md)

## Tests

`scripts/test.sh` runs the full suite on a Mac after a build. `scripts/test-languages.sh` runs the tests that need only Node.js, on any system. Set `GHOST_JDK17` to a JDK folder to include the checks that recompile recovered Java and compare its behavior.

## More

- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/MASTER_ROADMAP.md) and [release status](docs/RELEASE_READINESS.md)
- [Security model](SECURITY.md) and [privacy](docs/PRIVACY.md)
- [Extension SDK](sdk/README.md) and [MCP tools](docs/MCP_TOOLS.md)
- [All reports](docs/)

[MIT license](LICENSE)
