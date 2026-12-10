import { analyzeSource } from "./source.mjs";
import { analyzeBytecode } from "./bytecode.mjs";

import { recoverVirtualLua } from "./virtual.mjs";

export const luaRevision = "eclipse.3";
const signatures = [Buffer.from([27, 76, 117, 97]), Buffer.from([27, 76, 74])];

export function isLuaChunk(bytes) {
  return signatures.some((magic) => bytes.subarray(0, magic.length).equals(magic));
}

export function analyzeLua(bytes, mode = "lua") {
  if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024)
    throw Error("Lua analysis requires 1 byte to 2 MiB");
  const bytecode = isLuaChunk(bytes);
  if (mode === "luau") {
    const binary = bytecode || bytes[0] === 27 || bytes[0] < 9 || bytes.includes(0);
    if (binary) return envelope({
      info: { kind:"bytecode", version:"Luau", status:"unsupported" },
      diagnostics:[{message:bytecode ? "Selected Luau, but found a different VM signature" : "Luau bytecode is not decoded"}],
    });
    // A Lua 5.1 parse is useful syntax evidence. It cannot license a Luau rewrite.
    const lua = analyzeSource(bytes,{version:"5.1",syntaxOnly:true});
    lua.info.version = "Luau";
    lua.info.status = lua.ast?.length ? "partial" : "unsupported";
    lua.diagnostics.push({message:"Lua 5.1 syntax projection only. Luau types, runtime semantics and rewrites are unavailable."});
    return envelope(lua);
  }
  if (bytes[0] === 27 && !bytecode) throw Error("Unsupported or truncated Lua chunk signature");
  const result = bytecode ? analyzeBytecode(bytes) : analyzeSource(bytes, { version: mode === "lua" ? "auto" : mode });
  if (!bytecode) recoverVirtualLua(result);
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
