// An empty effect list is meaningful only when every word was classified.
const scalar = new Set(["copy","constant","integer","float","boolean","nil","return",
  "prepare-varargs","read-varargs","read-open-varargs","test-and-skip"]);
const arithmetic = new Set(["add","sub","mul","div","idiv","mod","pow","band","bor","bxor","shl","shr","compare-and-skip"]);
export function summarizeEffects(fn) {
  const events=[], kinds=new Set(), calls=[];
  let unknown=false;
  const add=(kind,i,details={})=>{
    kinds.add(kind);
    if(events.length<96) events.push({kind,pc:i.pc,offset:i.offset,...details});
  };
  let total=0;
  for(const i of fn.instructions) {
    if(i.auxiliary && i.semantics==="data") continue;
    if(i.fallbackOf!==undefined && fn.instructions[i.fallbackOf]?.ir?.fallbackPc===i.pc)continue;
    const op=i.ir?.operation;
    if(scalar.has(op)&&!i.invalid)continue;
    if(i.opcode==="JMP"&&!i.ir&&i.semantics==="modeled")continue;
    total++;
    if(!op||i.invalid){unknown=true;add("unresolved",i);continue;}
    if(op==="call"||op==="tail-call"){add("call",i);calls.push(i.pc);}
    else if(op==="index"||op==="set-index"){
      const [receiver,key]=i.ir.inputs;
      add(op==="index"?"indexed read":"indexed write",i,{receiver,key,mayDispatch:true});
    } else if(arithmetic.has(op))add("possible metamethod or error",i);
    else if(op==="closure"||op==="new-table")add("allocation",i);
    else if(op==="set-array-prefix")add("raw table write",i);
    else if(op==="read-upvalue"||op==="write-upvalue"||op==="close-upvalues")add(op,i);
    else {unknown=true;add("unresolved",i);}
  }
  return {classification:unknown?"incomplete":kinds.size?"effects or runtime dependencies":"frame-local scalar only",
    kinds:[...kinds],events,totalEvents:total,callSites:calls.length};
}
