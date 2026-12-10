// Coalesce SSA definitions only when a phi joins versions of the same
// register and width. Other lifetimes in that register keep their own names.
export function mergedLocals(fn, nameFor) {
  const sem = fn.semantic, defs = new Map(sem.ssa.map(d => [d.id,d]));
  const parent = new Map();
  function root(id) {
    let top=id;
    while (parent.has(top) && parent.get(top)!==top) top=parent.get(top);
    while (id!==top) { const next=parent.get(id); parent.set(id,top); id=next; }
    return top;
  }
  for (const phi of sem.ssa) {
    if (phi.op!=="phi" || !phi.live || !phi.operands.length ||
        !phi.operands.every(id=>defs.get(id)?.register===phi.register && defs.get(id).width===phi.width)) continue;
    const base=root(phi.id);
    parent.set(base,base);
    for (const id of phi.operands) parent.set(root(id),base);
  }
  if (!parent.size) return;
  const names=new Map(), assigned=new Map(), consumers=new Map();
  const extra=[];
  for (const d of sem.ssa) {
    if (parent.has(d.id)) {
      const key=root(d.id);
      if (!names.has(key)) {
        const name=nameFor("join:"+key,"merged"+(names.size+1),"Merged "+d.register+" at "+defs.get(key).address);
        names.set(key,name);
        extra.push({address:fn.address,ir:"variable",text:"uint"+d.width+"_t "+name+";"});
      }
    }
    if (!["input","phi"].includes(d.op)) assigned.set(d.address+"/"+d.register,d);
  }
  for (const ref of sem.references ?? []) {
    const key=ref.address+"/"+ref.user;
    if (!consumers.has(key)) consumers.set(key,[]);
    consumers.get(key).push(ref.definition);
  }
  function binding(id) { return parent.has(id) ? names.get(root(id)) : undefined; }
  function render(text,ids) {
    const replacements=new Map();
    for (const id of ids) if (binding(id)) replacements.set(defs.get(id).register,binding(id));
    return text.replace(/\b\w+\b/g, word=>replacements.get(word) ?? word);
  }
  const lines=sem.lines.map(row=>{
    const assignment=/^(\s*)(\w+) = (.*);$/.exec(row.text);
    const d=assignment && assigned.get(row.address+"/"+assignment[2]);
    if (d) return {...row,text:assignment[1]+(binding(d.id) ?? d.register)+" = "+render(assignment[3],d.operands)+";"};
    if (row.ir==="variable") {
      const reg=/^uint\d+_t (\w+) = in_\w+;$/.exec(row.text)?.[1];
      const name=reg && binding("in_"+reg);
      if (name) return {...row,text:row.text+" "+name+" = "+reg+";"};
      return row;
    }
    const user=row.ir.startsWith("return") ? "return" : "branch";
    return {...row,text:render(row.text,consumers.get(row.address+"/"+user) ?? [])};
  });
  return [...extra,...lines];
}
