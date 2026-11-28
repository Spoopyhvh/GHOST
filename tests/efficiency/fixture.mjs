// GHOST 9.2 Operation Efficiency: disposable synthetic fixtures.
//
// Every benchmark and security test builds its own store in a temporary
// directory from synthetic sources generated here. No user project, evidence
// or investigation is read or exposed.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const root = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");

const nativeSource = (variant) => `#include <stdint.h>
int helper(int x){ return x*7+3; }
int classify(int a,int b){ if(a>b) return helper(a-b); if(a==b) return ${variant === 2 ? 1 : 0}; return -helper(b-a); }
uint32_t mix(uint32_t h,uint32_t v){ h^=v; h*=0x01000193u; return h; }
uint32_t mix_all(const uint32_t *p,int n){ uint32_t h=0x811c9dc5u; for(int i=0;i<n;i++) h=mix(h,p[i]); return h; }
long triple_shift(long x){ return (x<<1)+x; }
long triple_mul(long x){ return x*${variant === 2 ? 5 : 3}; }
long low_only(long x){ return (unsigned)x; }
long ident(long x){ return x; }
const char* label(int n){ return n>5 ? "SYNTHETIC_HIGH" : "SYNTHETIC_LOW"; }
int dispatch(int op,int a,int b){ switch(op){case 0:return a+b;case 1:return a-b;case 2:return classify(a,b);default:return (int)mix((uint32_t)a,(uint32_t)b);} }
`;

// About 160 functions with call chains, constants and strings.
function largeSource() {
  let s = "#include <stdint.h>\n#include <stdio.h>\n";
  for (let i = 0; i < 160; i++) {
    const callee = i > 0 ? `stage_${(i * 7) % i}(x ^ ${i})` : "x";
    s += `__attribute__((noinline)) int stage_${i}(int x){ if (x > ${i * 13}) return ${callee} + 0x${(0x1000 + i * 37).toString(16)}; return x * ${i + 3}; }\n`;
  }
  s += 'int main(int argc,char**argv){ int t=0; for(int i=0;i<160;i++) t+=stage_159(argc+i); printf("SYNTHETIC_TOTAL %d\\n", t); return t & 1; }\n';
  return s;
}

const luaSource = `local M = {}
local LIMIT = 10
local function clamp(v, lo, hi)
  if v < lo then return lo elseif v > hi then return hi end
  return v
end
function M.score(items)
  local total = 0
  for i = 1, #items do
    total = total + clamp(items[i] * 2, 0, LIMIT)
  end
  return total
end
function M.label(n)
  if n > 5 then return "HIGH_" .. tostring(n) end
  return "LOW"
end
return M
`;

export function buildFixture({ prefix = "ghost-eff-", writes = false, extraEnv = {} } = {}) {
  const temp = mkdtempSync(join(tmpdir(), prefix));
  const env = { ...process.env, GHOST_STORE: join(temp, "store"), ...extraEnv };
  delete env.GHOST_OFFLINE;
  delete env.GHOST_MCP_PROFILE;
  if (writes) env.GHOST_WRITES = "1";
  else delete env.GHOST_WRITES;
  const admin = (...args) =>
    execFileSync(join(root, "ghost-project"), args, { env, encoding: "utf8", timeout: 60000 }).trim();
  const cc = (src, out, extra = []) => {
    const c = join(temp, out + ".c");
    writeFileSync(c, src);
    execFileSync("/usr/bin/clang", ["-arch", "arm64", "-O1", ...extra, c, "-o", join(temp, out)]);
    return join(temp, out);
  };
  const v1 = cc(nativeSource(1), "synthetic_v1.o", ["-c"]);
  const v2 = cc(nativeSource(2), "synthetic_v2.o", ["-c"]);
  const big = cc(largeSource(), "synthetic_large");
  const lua = join(temp, "synthetic_module.lua");
  writeFileSync(lua, luaSource);
  const ids = {
    native: admin("approve", v1),
    nativeV2: admin("approve", v2),
    large: admin("approve", big),
    lua: admin("approve", lua, "lua"),
  };
  const report = (path, mode = []) => JSON.parse(execFileSync(join(root, "GhostCLI"), [path, ...mode], { maxBuffer: 1 << 28 }));
  const reports = { native: report(v1), nativeV2: report(v2), large: report(big), lua: report(lua, ["lua"]) };
  const fn = (r, name) => r.functions.find((f) => f.name === name || f.name === "_" + name)?.address;
  const fns = {
    classify: fn(reports.native, "classify"),
    helper: fn(reports.native, "helper"),
    mix: fn(reports.native, "mix"),
    mixAll: fn(reports.native, "mix_all"),
    dispatch: fn(reports.native, "dispatch"),
    tripleShift: fn(reports.native, "triple_shift"),
    tripleMul: fn(reports.native, "triple_mul"),
    lowOnly: fn(reports.native, "low_only"),
    ident: fn(reports.native, "ident"),
    classifyV2: fn(reports.nativeV2, "classify"),
    tripleMulV2: fn(reports.nativeV2, "triple_mul"),
    stage: fn(reports.large, "stage_100"),
    main: fn(reports.large, "main"),
  };
  for (const id of [ids.native, ids.nativeV2, ids.large]) {
    try { admin("atlas-index", id); } catch {}
    try { admin("knowledge-index", id); } catch {}
  }
  // Shared evidence and a shared investigation with mixed hypothesis states.
  const classifyInstr = reports.native.instructions.find((i) => i.address === fns.classify);
  const ev = JSON.parse(admin("evidence-capture", ids.native, fns.classify, "Entry compares a and b (synthetic)", "fixture"));
  admin("evidence-share", ids.native, ev.id, "on");
  const evPrivate = JSON.parse(admin("evidence-capture", ids.native, fns.mix, "PRIVATE_FIXTURE_NOTE", "fixture"));
  const inv = JSON.parse(admin("investigation-create", ids.native, "Synthetic classify review", "Determine how classify orders its inputs", "fixture"));
  const h1 = JSON.parse(admin("investigation-hypothesis", ids.native, inv.id, "classify returns helper(a-b) when a>b", "fixture"));
  const h2 = JSON.parse(admin("investigation-hypothesis", ids.native, inv.id, "classify is symmetric", "fixture"));
  const h3 = JSON.parse(admin("investigation-hypothesis", ids.native, inv.id, "Equal inputs return zero", "fixture"));
  admin("investigation-status", ids.native, inv.id, h1.id, "1", "confirmed", "fixture", "matches decompilation");
  admin("investigation-status", ids.native, inv.id, h2.id, "1", "rejected", "fixture");
  admin("investigation-link", ids.native, inv.id, h1.id, ev.id, "1", "supports", "fixture");
  const cp = JSON.parse(admin("investigation-checkpoint", ids.native, inv.id, "after first pass", "fixture"));
  admin("investigation-share", ids.native, inv.id, "on");
  const privateInv = JSON.parse(admin("investigation-create", ids.native, "PRIVATE_FIXTURE_INV", "PRIVATE_FIXTURE_OBJECTIVE", "fixture"));
  return {
    temp, env, admin, ids, fns, reports, classifyInstr,
    evidence: { shared: ev.id, private: evPrivate.id },
    investigation: { id: inv.id, hypotheses: [h1.id, h2.id, h3.id], checkpoint: cp.id, private: privateInv.id },
    files: { v1, v2, big, lua },
  };
}
