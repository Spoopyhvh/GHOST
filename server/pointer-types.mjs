// Summarize pointer identities along straight-line register copies. Only ABI
// values cross function boundaries; loads through another pointer, spills,
// control-flow joins and unknown calls end the local identity.
import {x86Carrier,wideX86} from "../Sources/GhostIntelligence/layout.mjs";

export function propagatePointerTypes(report,notes,carriers,rowsFor,layouts) {
  const states=new Map(), edges=new Map(), uses=new Map(), work=[];
  const addresses=new Set(report.functions.map(f=>f.address));
  const arm=report.info.architecture==="arm64", returned=arm?"x0":"rax";
  const result=address=>address+"/return";
  const param=(address,index)=>address+"/arg"+index;
  const add=(key,type,source)=>{
    if (!states.has(key)) states.set(key,new Map());
    const state=states.get(key);
    if (state.has(type) || state.size>=2) return;
    state.set(type,source); work.push([key,type,source]);
  };
  const connect=(a,b,site)=>{
    if (!a) return;
    if (!edges.has(a)) edges.set(a,[]);
    edges.get(a).push([b,site]);
  };
  const structName=text=>/^\s*(?:const\s+)?struct\s+([A-Za-z_]\w*)\s*\*\s*(?:[A-Za-z_]\w*)?\s*$/.exec(text)?.[1];
  for(const f of report.functions) {
    const declaration=notes.get(f.address+"/signature");
    const signature=declaration && /^(.+?[ *])([A-Za-z_]\w*)\s*\(([^()]*)\)$/.exec(declaration);
    if(signature){
      const ret=structName(signature[1]); if(ret)add(result(f.address),ret,"declared return at "+f.address);
      const args=signature[3].split(",");
      // Unknown ABI classes (floating, aggregate, variadic) can shift later carriers.
      for(let n=0;n<args.length && n<carriers.length;n++){
        const type=structName(args[n]);
        if(type)add(param(f.address,n),type,"declared parameter at "+f.address);
        else if(!/^\s*(?:(?:const )?(?:void|char|int|unsigned|long|size_t|u?int(?:8|16|32|64)_t))\s*(?:\*\s*)?(?:\s+[A-Za-z_]\w*)?\s*$/.test(args[n]))break;
      }
    }
    const rows=rowsFor(report,f), byAddress=new Map(rows.map(i=>[i.address,i]));
    const reachable=new Set(f.cfg.reachable), observations=layouts.get(f.address)??[];
    const fields=new Map(observations.map(r=>[r.instruction,r]));
    if (!rows.length || rows.length>4096) continue;
    for(const block of f.cfg.nodes) {
      if(!reachable.has(block.address))continue;
      const regs=new Map();
      if(block.address===f.address)carriers.forEach((r,n)=>regs.set(r,param(f.address,n)));
      for(let pc=BigInt(block.address);pc<BigInt(block.end);){
        const i=byAddress.get("0x"+pc.toString(16));
        if(!i || !i.size || !Array.isArray(i.writes))break;
        pc+=BigInt(i.size);
        const field=fields.get(i.address);
        if(field){
          const node=regs.get(field.base)??(f.address+"/base/"+field.firstAccess+"/"+field.base);
          regs.set(field.base,node);
          const type=notes.get(f.address+"/layout:"+field.firstAccess+":"+field.base);
          if(type)add(node,type,"analyst layout at "+field.firstAccess);
          uses.set(i.address,node);
        }
        if(i.flow==="call"){
          if(!i.resolution && addresses.has(i.target)) {
            carriers.forEach((r,n)=>connect(regs.get(r),param(i.target,n),i.address));
            regs.clear();regs.set(returned,result(i.target));
          }else regs.clear();
          continue;
        }
        if(i.flow==="return" && !i.resolution)connect(regs.get(returned),result(f.address),i.address);
        const parts=i.operands.split(", ");
        const wide=r=>arm?/^x\d+$/.test(r):wideX86.test(r);
        const source=!i.resolution && i.mnemonic==="mov" && parts.length===2 &&
          parts.every(wide) && regs.get(parts[1]);
        for(const r of i.writes)regs.delete(arm?r.replace(/^w/,"x"):x86Carrier(r));
        if(source)regs.set(parts[0],source);
        if(i.resolution || i.flow==="unknown")regs.clear();
      }
    }
  }
  for(let n=0;n<work.length;n++){
    const [key,type,source]=work[n];
    for(const [dest,site] of edges.get(key)??[])
      add(dest,type,source.slice(0,200)+" via "+site);
  }
  return new Map([...uses].map(([at,key])=>[at,states.get(key)]));
}
