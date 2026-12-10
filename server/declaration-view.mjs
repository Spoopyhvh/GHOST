import { propagatePointerTypes } from "./pointer-types.mjs";
import { storeSummary, callMemory } from "./call-memory.mjs";
import { recoverLocals } from "./local-values.mjs";
import { objectLayout } from "../Sources/GhostIntelligence/layout.mjs";

const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
const scalar = /^(?:u?int(?:8|16|32|64)_t|size_t|char|int|unsigned|long)$/;
const pointer = /^(?:const )?(?:void|u?int(?:8|16|32|64)_t|char|int|struct [A-Za-z_]\w*)\s*\*$/;
const conventions = {
  "Apple ARM64": ["x0","x1","x2","x3","x4","x5","x6","x7"],
  "System V AMD64 family": ["rdi","rsi","rdx","rcx","r8","r9"],
  "Microsoft x64": ["rcx","rdx","r8","r9"],
};

const aliases = {edi:"rdi",di:"rdi",dil:"rdi",esi:"rsi",si:"rsi",sil:"rsi",
          edx:"rdx",dx:"rdx",dl:"rdx",dh:"rdx",ecx:"rcx",cx:"rcx",cl:"rcx",ch:"rcx"};

function callText(declaration, abi) {
  const fallback = "/* Analyst signature: " + declaration + " */";
  const match = /^(.+?[ *])([A-Za-z_]\w*)\s*\(([^()]*)\)$/.exec(declaration.trim());
  const carriers = conventions[abi];
  if (!match || !carriers) return fallback;
  const result = match[1].trim();
  if (!(result === "void" || scalar.test(result) || pointer.test(result))) return fallback;
  const params = match[3].trim();
  if (!params) return fallback;
  const args = params === "void" ? [] : params.split(",").map(s => s.trim());
  if (args.length > carriers.length) return fallback;
  const rendered = [];
  for (const [i, arg] of args.entries()) {
    let type = arg;
    if (!scalar.test(type) && !pointer.test(type))
      type = arg.replace(/([ *])[A-Za-z_]\w*$/, "$1").trim();
    if (!scalar.test(type) && !pointer.test(type)) return fallback;
    rendered.push("(" + type + ")" + carriers[i]);
  }
  return match[2] + "(" + rendered.join(", ") + "); /* Analyst signature */";
}

function bindingKind(row) { return "layout:" + row.firstAccess + ":" + row.base; }
function memberDeclaration(value, width) {
  if (typeof value !== "string") return null;
  const parts = value.split(" ");
  const name = parts.at(-1);
  const type = parts.length === 1 ? "uint" + width * 8 + "_t" : parts[0];
  if (parts.length > 2 || !identifier.test(name) ||
      !["int" + width * 8 + "_t", "uint" + width * 8 + "_t"].includes(type)) return null;
  return {name, type};
}
function memberKind(type, row) { return "member:" + type + ":" + row.offset + ":" + row.bytes; }

// Saved reports are address ordered. Binary search keeps inspection linear in
// the total number of instructions visited, even for many small functions.
function instructionsFor(report, fn) {
  const all = report.instructions, start = BigInt(fn.address), end = BigInt(fn.end);
  let lo = 0, hi = all.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (BigInt(all[mid].address) < start) lo = mid + 1;
    else hi = mid;
  }
  const rows = [];
  while (lo < all.length && BigInt(all[lo].address) < end) rows.push(all[lo++]);
  return rows;
}

function carriersSupported(info) {
  return info.endianness === "little" && Object.hasOwn(conventions,info.abiHint);
}

export function declarationView(report, notes) {
  if (!["arm64", "x86_64"].includes(report.info?.architecture) ||
      !Array.isArray(report.instructions)) return report;
  const values = new Map(notes.map(n => [n.address + "/" + n.kind, n.text]));
  const root = report.functions[0]?.address;
  const targets = new Set(report.functions.map(f => f.address));
  // Only an entry-block access through an untouched ABI carrier can describe
  // an incoming argument. A later register reuse must not change its type.
  const inferred = new Map(), stores = new Map();
  const trackStores = carriersSupported(report.info);
  if (trackStores) for (const fn of report.functions) {
    const summary = storeSummary(fn,instructionsFor(report,fn),report.info.abiHint);
    if (summary) stores.set(fn.address,summary);
  }
  const carriers = conventions[report.info.abiHint] ?? [];
  for (const fn of report.functions) {
    const end = fn.cfg?.nodes?.[0]?.end;
    if (!end || !carriers.length) continue;
    const live = new Set(carriers), observations = new Set();
    for (const ins of instructionsFor(report, fn)) {
      if (BigInt(ins.address) >= BigInt(end) || ins.flow !== "next" || ins.resolution ||
          !Array.isArray(ins.writes)) break;
      const base = ins.byteBufferBase;
      if (live.has(base)) observations.add(base);
      for (const reg of ins.writes) {
        live.delete(aliases[reg] ?? reg.replace(/^w(\d+)$/, "x$1").replace(/^(r\d+)[dwb]$/, "$1"));
      }
    }
    if (observations.size) inferred.set(fn.address, [...observations].join(", "));
  }
  const layouts=new Map();
  for (const fn of report.functions)
    layouts.set(fn.address,objectLayout(report.info,fn,instructionsFor(report,fn)).rows);
  const pointerTypes = carriers.length && notes.some(n=>n.kind.startsWith("layout:") || n.kind==="signature") ?
    propagatePointerTypes(report,values,carriers,instructionsFor,layouts) : new Map();
  for (const fn of report.functions) {
    const instructions = instructionsFor(report, fn);
    const byAddress = new Map(instructions.map(i => [i.address, i]));
    const edits = [];
    const lines = new Map();
    const seen = new Set();
    const option = (address, kind, label) => {
      if (!seen.has(kind)) edits.push({address, kind, label});
      seen.add(kind);
    };
    for (const row of layouts.get(fn.address)) {
      if (row.offset < 0) continue;
      const candidates=pointerTypes.get(row.instruction);
      const kind = bindingKind(row);
      if (row.pattern === "multiple-offsets") option(fn.address, kind, "Structure on " + row.base + " at " + row.firstAccess);
      const explicit = values.get(fn.address + "/" + kind);
      if (!explicit && candidates?.size>1) {
        lines.set(row.instruction,"/* Ambiguous pointer type: "+[...candidates.keys()].join(" or ")+" */ "+
          (byAddress.get(row.instruction)?.mnemonic??"")+" "+(byAddress.get(row.instruction)?.operands??""));
        continue;
      }
      const type = explicit ?? candidates?.keys().next().value;
      if (!type || !identifier.test(type)) continue;
      const member = memberKind(type, row);
      option(root, member, type + " +" + row.offset + " (" + row.bytes + " bytes)");
      const declaration = memberDeclaration(values.get(root + "/" + member), row.bytes);
      if (!declaration) continue;
      const {name, type: fieldType} = declaration;
      const reg = row.operand ?? byAddress.get(row.instruction).operands.split(",")[0];
      const field = "((struct " + type + " *)" + row.base + ")->" + name;
      const value = reg.endsWith("zr") ? "0" : reg;
      const text = row.access === "write" ? field + " = (" + fieldType + ")" + value + ";" :
        reg.endsWith("zr") ? "(void)" + field + ";" : reg + " = " + (row.operator ? reg + " " + row.operator + " " : "") + "(uint" + row.bytes*8 + "_t)" + field + ";";
      lines.set(row.instruction, text + (explicit ? " /* Analyst field */" : " /* inferred from "+candidates.get(type)+" */"));
    }
    for (const ins of instructions) {
      if (ins.flow !== "call" || ins.resolution || !targets.has(ins.target)) continue;
      const decl = values.get(ins.target + "/signature");
      if (decl) lines.set(ins.address, callText(decl, report.info.abiHint));
      else if (inferred.has(ins.target))
        lines.set(ins.address, "/* Call " + ins.target + " · inferred byte-buffer argument: " + inferred.get(ins.target) + " */");
    }
    recoverLocals(fn, values, option);
    if (stores.size && instructions.some(i => i.flow === "call" && stores.has(i.target))) {
      const effects = callMemory(fn,instructions,stores,report.info.abiHint);
      if (effects.length) {
        fn.callMemory = effects;
        const displayed = new Map((fn.localLines ?? fn.pseudocode).map(r=>[r.address,r.text]));
        for (const e of effects) {
          const label=e.status==="reaching" ? "reads field written" : "possible field write";
          const base=lines.get(e.read) ?? displayed.get(e.read);
          if (base) lines.set(e.read,base+" /* "+label+" at "+e.store+" via call "+e.call+" */");
        }
      }
    }
    fn.declarationOptions = edits;
    fn.declarationLines = Object.fromEntries(lines);
  }
  return report;
}

export function checkLayoutEdit(report, notes, address, kind, text) {
  if (kind.startsWith("member:")) {
    if (!memberDeclaration(text, Number(kind.split(":").at(-1))))
      throw Error("Enter a field name with an optional integer type matching its observed width");
  } else if (!identifier.test(text)) throw Error("Use a C identifier up to 48 characters");
  declarationView(report, notes);
  if (kind.startsWith("local:")) {
    const fn = report.functions.find(f => f.address === address);
    const value = fn?.locals?.find(l => l.kind === kind);
    const reserved = /^(?:arg\d+|in_\w+|u?int\d+_t|auto|break|case|char|const|continue|default|do|double|else|enum|extern|float|for|goto|if|inline|int|long|register|restrict|return|short|signed|sizeof|static|struct|switch|typedef|union|unsigned|void|volatile|while|fma|fmaf)$/;
    if (!value || reserved.test(text) || fn.locals.some(l => l.kind !== kind && (l.name === text || l.suggested === text)) ||
        (fn.semantic?.ssa ?? []).some(d=>d.register === text) ||
        (fn.pseudocode ?? []).some(row=>row.text.match(/\b[A-Za-z_]\w*\b/g)?.includes(text) && text !== value.suggested))
      throw Error("Choose a distinct local name for this function");
  }
  if (!report.functions.some(fn => fn.declarationOptions?.some(o => o.address === address && o.kind === kind)))
    throw Error("Unknown structure binding or member");
}
