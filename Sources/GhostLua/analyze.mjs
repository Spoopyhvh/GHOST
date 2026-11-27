import { analyzeSource } from "./source.mjs";
import { analyzeBytecode } from "./bytecode.mjs";

export const luaRevision = "8.1.0";
const signatures = [Buffer.from([27, 76, 117, 97]), Buffer.from([27, 76, 74])];

export function isLuaChunk(bytes) {
  return signatures.some((magic) => bytes.subarray(0, magic.length).equals(magic));
}

export function analyzeLua(bytes, mode = "lua") {
  if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024)
    throw Error("Lua analysis requires 1 byte to 2 MiB");
  const bytecode = isLuaChunk(bytes);
  if (mode === "luau" && !bytes.subarray(0, 1).equals(Buffer.of(27)))
    return envelope({
      info: { kind: "bytecode", version: "Luau", status: "unsupported" },
      diagnostics: [{ message: "Luau bytecode is not decoded" }],
    });
  const result = bytecode ? analyzeBytecode(bytes) : analyzeSource(bytes, { version: mode === "lua" ? "auto" : mode });
  return envelope(result);
}

function envelope(lua) {
  return {
    schema: 2,
    info: {
      format: lua.info.kind === "source" ? "Lua source" : "Lua bytecode",
      architecture: "Lua VM",
      decoder: "GhostLua",
      entry: null,
      instructionLimitReached: false,
      engineRevision: luaRevision,
    },
    functions: [],
    sections: [],
    instructions: [],
    symbols: [],
    architectures: [],
    segments: [],
    libraries: [],
    strings: [],
    relocations: [],
    xrefs: [],
    lua,
  };
}
