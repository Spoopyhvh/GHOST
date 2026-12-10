import { mergedLocals } from "./merged-locals.mjs";
// Local bindings refer to one emitted definition or one verified loop lifetime.
// Keep the engine statements intact for evidence and render names separately.
const token = /\b[A-Za-z_]\w*\b/g;
const replace = (text, names) => text.replace(token, word => names.get(word) ?? word);

export function recoverLocals(fn, values, option) {
  const locals = [];
  const nameFor = (key, suggested, label) => {
    const kind = "local:" + key;
    option(fn.address, kind, label);
    const name = values.get(fn.address + "/" + kind) ?? suggested;
    locals.push({kind, name, suggested});
    return name;
  };
  let lines;
  if (fn.bufferFunctionLines?.length) {
    const names = new Map();
    for (const [name, key] of Object.entries(fn.bufferNames))
      names.set(name, nameFor(key,name,"Buffer local "+name));
    lines = fn.bufferFunctionLines.map(row => ({...row,text:replace(row.text,names)}));
  } else if (fn.floatingPointLines?.length) {
    const names = new Map();
    for (const row of fn.floatingPointLines) {
      const definition = /^\s*(?:float|double) (value\d+) =/.exec(row.text);
      if (definition) names.set(definition[1],nameFor(row.address + ":fp",definition[1],
        "Local " + definition[1] + " at " + row.address));
    }
    lines = fn.floatingPointLines.map(row => ({...row,text:replace(row.text,names)}));
  } else if (fn.semantic?.status === "modeled" && fn.cfg?.reachable?.length === 1) {
    const defs = new Map((fn.semantic.ssa ?? []).map(d => [d.id,d]));
    const named = new Map();
    // Definitions at the same address can describe separate effects. Match the
    // emitted destination and resolve each source through that definition's operands.
    const at = new Map();
    for (const d of defs.values()) {
      if (!at.has(d.address)) at.set(d.address,new Map());
      if (!["input","phi"].includes(d.op)) at.get(d.address).set(d.register,d);
    }
    const returns = new Map((fn.semantic.references ?? []).filter(r=>r.user==="return")
      .map(r=>[r.address, r.definition]));
    lines = (fn.semantic.lines ?? []).map(row => {
      const assignment = /^(\s*)(\w+) = (.*);$/.exec(row.text);
      const d = assignment && at.get(row.address)?.get(assignment[2]);
      if (d && [32,64].includes(d.width)) {
        const names = new Map();
        for (const id of d.operands) if (named.has(id)) names.set(defs.get(id).register,named.get(id));
        const suggested = "local" + (named.size+1);
        const name = nameFor("ssa:" + d.id,suggested,"Local " + suggested + " (" + d.register + " at " + row.address + ")");
        named.set(d.id,name);
        return {...row,text:assignment[1]+"uint"+d.width+"_t "+name+" = "+replace(assignment[3],names)+";"};
      }
      const id = returns.get(row.address);
      if (row.ir.startsWith("return.") && named.has(id))
        return {...row,text:replace(row.text,new Map([[defs.get(id).register,named.get(id)]]))};
      return row;
    });
  } else if (fn.semantic?.status === "modeled" && fn.semantic.ssa && fn.semantic.lines) {
    lines = mergedLocals(fn, nameFor);
  } else if (fn.semantic?.status !== "modeled") {
    lines = [...(fn.pseudocode ?? [])];
    for (let begin=0; begin<lines.length; begin++) {
      if (!lines[begin].text.startsWith("do { ") || !lines[begin].ir.startsWith("buffer.")) continue;
      let end=begin;
      while (end<lines.length && lines[end].ir.startsWith("buffer.") && lines[end].ir!=="buffer.loop.backedge") end++;
      if (lines[end]?.ir !== "buffer.loop.backedge") continue;
      const loop = lines.slice(begin,end+1);
      const roles = new Map();
      const overwritten = new Set();
      const ambiguous = new Set();
      const aliases = r => r.replace(/^w(\d+)$/,"x$1").replace(/^e(ax|bx|cx|dx|si|di)$/,"r$1")
        .replace(/^(r\d+)[dwb]$/,"$1").replace(/^([abcd])[lh]$/,"r$1x");
      const byCarrier = new Map(), previouslyRead = new Set();
      for (const row of loop) {
        const text = row.text.replace(/^do \{ /,"");
        const load = /\(\(uint8_t \*\)(\w+)\)\[(\w+)\]/.exec(text);
        if (load) {
          roles.set(load[1],"buffer");
          if (!/^\d/.test(load[2])) roles.set(load[2],"index");
        }
        const set = /^(\w+) = (.*);/.exec(text);
        if (set) {
          if (overwritten.has(set[1])) ambiguous.add(set[1]);
          if (row.ir === "buffer.load.u8" && (previouslyRead.has(set[1]) ||
              (set[2].match(token) ?? []).includes(set[1]))) ambiguous.add(set[1]);
          overwritten.add(set[1]);
          if (row.ir === "buffer.load.u8") roles.set(set[1],"element");
          else if (set[2].startsWith(set[1]+" + ")) roles.set(set[1],"accumulator");
        }
        for (const reg of (set ? set[2] : text).match(token) ?? []) previouslyRead.add(reg);
        const counter = /^(\w+) -= 1;/.exec(text);
        if (counter) roles.set(counter[1],"remaining");
        for (const r of text.match(token) ?? []) {
          const base = aliases(r);
          if (byCarrier.has(base) && byCarrier.get(base)!==r) ambiguous.add(base);
          byCarrier.set(base,r);
        }
      }
      const names = new Map(), counts = new Map();
      for (const [reg,role] of roles) {
        if (ambiguous.has(reg) || ambiguous.has(aliases(reg))) continue;
        const n = (counts.get(role) ?? 0)+1;
        counts.set(role,n);
        const suggested = role+(n===1 ? "" : n);
        names.set(reg,nameFor(loop[0].address+":"+reg,suggested,"Loop "+suggested+" ("+reg+" at "+loop[0].address+")"));
      }
      for (let i=begin;i<=end;i++) lines[i]={...lines[i],text:replace(lines[i].text,names)};
      begin=end;
    }
  }
  if (locals.length) {
    fn.locals = locals;
    fn.localLines = lines;
  }
}
