"""Frozen project holdout. Supply pinned upstream release archives; no network or tuning during scoring."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

# Entire upstream projects are reserved for evaluation. The oracle panel is
# fixed here before running either engine. Report the remaining inventory too.
projects = {
    "xxhash": ("xxHash-0.8.2", "xxhash.c", "baee0c6afd4f03165de7a4e67988d16f0f2b257b51d0e3cb91909302a26a79c4",
               {"XXH_versionNumber": ("unsigned", []), "XXH32": ("unsigned", ["buf","len","seed"]),
                "XXH64": ("uint64_t", ["buf","len","seed"]), "XXH32_hashFromCanonical": ("unsigned",["buf"]),
                "XXH32_canonicalFromHash": ("void",["buf","seed"])}),
    "utf8proc": ("utf8proc-2.9.0", "utf8proc.c", "18c1626e9fc5a2e192311e36b3010bfc698078f692888940f1fa150547abb0c1",
                 {"utf8proc_codepoint_valid": ("_Bool",["cp"]), "utf8proc_tolower": ("int",["cp"]),
                  "utf8proc_charwidth": ("int",["cp"]), "utf8proc_encode_char": ("long",["cp","buf"])})
}

def run(*cmd, **kw):
    return subprocess.run(cmd, capture_output=True, timeout=120, **kw)

def score(fn,name,contract,arch,root,obj,flags,project,case=None):
    ret,args=contract
    if fn is None: return {"status":"missing","reason":"Function entry was not discovered"}
    sem=fn["semantic"]
    native={"state":"&left_state","buf":"left","len":"n%65","cp":"cp","seed":"seed"}
    rebuilt={**native,"state":"(uintptr_t)&right_state","buf":"(uintptr_t)right"}
    whole=fn.get("integerLeafLines") or fn.get("stackFunctionLines") or fn.get("bufferFunctionLines") or fn.get("floatingPointLines")
    if whole:
        body="\n".join(r["text"] for r in whole)
        recovered=re.search(r"\brecovered_\d+",body).group()
        call=recovered+"("+",".join("right" if k=="buf" else "&right_state" if k=="state" else native[k] for k in args)+")"
    elif sem["status"]=="modeled" and sem.get("lines"):
        regs=["x0","x1","x2","x3"] if arch=="arm64" else ["rdi","rsi","rdx","rcx"]
        low=["w0","w1","w2","w3"] if arch=="arm64" else ["edi","esi","edx","ecx"]
        params={r:rebuilt[k] for n,k in enumerate(args) for r in (regs[n],low[n])}
        if any(r not in params for r in sem["inputs"]): return {"status":"unverified-abi","reason":"Entry carrier outside the oracle signature"}
        t="uint"+str(sem["valueBits"])+"_t"
        if ret in ("long","uint64_t") and t=="uint32_t": return {"status":"partial","blocker":{"address":fn["address"],"kind":"abi-width","reason":"32-bit return projection for a 64-bit oracle"}}
        body=f"static {t} recovered("+(",".join(t+" in_"+r for r in sem["inputs"]) or "void")+"){\n"
        body+="\n".join(l["text"] for l in sem["lines"])+"\n}"
        call="recovered("+",".join(params[r] for r in sem["inputs"])+")"
    else: return {"status":"partial","blocker":fn["firstBlocker"]}
    # Use upstream prototypes, independent initialized memory, identical input
    # values and every output byte. Decode no user-supplied executables.
    header="xxhash.h" if project=="xxhash" else "utf8proc.h"
    original=name+"("+",".join("(void*)left" if k=="buf" else native[k] for k in args)+")"
    if ret=="void":
        comparison=original+";"+call+";int different=0;"
        values='"null","null"'
    else:
        comparison=f"{ret} a={original};{ret} b={call};int different=a!=b;"
        fmt="%lld" if ret in ("long","int") else "%llu"
        cast="long long" if ret in ("long","int") else "unsigned long long"
        comparison+=f'char a_text[32],b_text[32];snprintf(a_text,32,"{fmt}",({cast})a);snprintf(b_text,32,"{fmt}",({cast})b);'
        values="a_text,b_text"
    harness=root/"check.c"
    start,stop=(case,case+1) if case is not None else (0,512)
    harness.write_text(f'#include "{header}"\n#include <stdint.h>\n#include <stdio.h>\n#include <string.h>\n'+body+
        f"\nint main(void){{for(unsigned n={start};n<{stop};n++){{"+"""
unsigned char left[80],right[80];
for(unsigned i=0;i<80;i++)left[i]=right[i]=(unsigned char)(n*37+i*91);
uint64_t seed=(uint64_t)n*0x123456789ULL;
uint64_t left_state=seed,right_state=seed;
int cp=n<128?(int)n:n%5==0?-1:(int)((n*7937u)%0x120000);
"""+comparison+"""
int offset=0;while(offset<80 && left[offset]==right[offset])offset++;
if(different || offset<80 || left_state!=right_state){
printf("%u %s %s %d %d %d %llu %llu",n,"""+values+""",offset,offset<80?left[offset]:0,offset<80?right[offset]:0,(unsigned long long)left_state,(unsigned long long)right_state);
return 1;}}return 0;}""")
    exe=root/"check"
    build=run("clang","-arch",arch,"-O1","-I",str(obj.parent.parent/flags),harness,obj,"-o",exe)
    if build.returncode: return {"status":"compile-failure","reason":build.stderr.decode()[:500]}
    try: result=run(exe)
    except subprocess.TimeoutExpired: return {"status":"timeout"}
    if result.returncode==0: return {"status":"validated"}
    if result.returncode!=1: return {"status":"execution-failure","exit":result.returncode}
    index,a,b,offset,left,right,state_original,state_rebuilt=result.stdout.decode().split()
    n=int(index)
    inputs={"state":n*0x123456789,"len":n%65,"seed":n*0x123456789,"buf":bytes((n*37+i*91)%256 for i in range(80)).hex(),
            "cp":n if n<128 else -1 if n%5==0 else n*7937%0x120000}
    return {"status":"wrong-result","case":n,"inputs":{k:inputs[k] for k in args},
            "originalReturn":None if a=="null" else int(a),"rebuiltReturn":None if b=="null" else int(b),
            **({"stateMismatch":{"original":int(state_original),"rebuilt":int(state_rebuilt)}} if state_original!=state_rebuilt else {}),
            "firstDifferingByte":None if offset=="80" else {"offset":int(offset),"original":int(left),"rebuilt":int(right)}}

def source_coverage(rows):
    groups={}
    for row in rows:
        groups.setdefault((row["project"],row["name"]),[]).append(row["status"])
    return {"variants":len(rows),"validatedVariants":sum(r["status"]=="validated" for r in rows),
            "sourceFunctions":len(groups),"validatedInAnyVariant":sum("validated" in g for g in groups.values()),
            "validatedInEveryTestedVariant":sum(all(s=="validated" for s in g) for g in groups.values())}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--archives",required=True,type=Path)
    p.add_argument("--cli",type=Path,default=Path("dist/GhostCLI"))
    p.add_argument("--out",required=True,type=Path)
    p.add_argument("--replay",type=Path,help="Rerun a saved mismatch and exit nonzero unless it now passes")
    p.add_argument("--compare",type=Path,help="Compare scored functions and their first blockers against an earlier report")
    a=p.parse_args()
    replay=json.loads(a.replay.read_text()) if a.replay else {}
    if a.replay and (type(replay.get("case")) is not int or not 0<=replay["case"]<512):
        p.error("Regression case must be an integer from 0 through 511")
    def selected(key,value): return key not in replay or replay[key]==value
    cli=a.cli.resolve()
    report={"compiler":run("clang","--version").stdout.decode().splitlines()[0],
            "engine_sha256":hashlib.sha256(cli.read_bytes()).hexdigest(),"projects":{},"rows":[],"inventory":[]}
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp); build=root/"build";build.mkdir()
        for project,(folder,src,digest,panel) in projects.items():
            if not selected("project",project): continue
            archive=a.archives/(project+".tgz")
            assert hashlib.sha256(archive.read_bytes()).hexdigest()==digest,"Archive hash mismatch"
            with tarfile.open(archive) as t:
                for entry in t.getmembers():
                    if entry.isfile() and Path(entry.name).parts[0]==folder and ".." not in Path(entry.name).parts:
                        out=root/entry.name;out.parent.mkdir(parents=True,exist_ok=True)
                        out.write_bytes(t.extractfile(entry).read())
            report["projects"][project]=digest
            for arch in ["arm64","x86_64"]:
                for opt in ["-O0","-O2","-Os"]:
                    if not selected("arch",arch) or not selected("opt",opt): continue
                    obj=build/"project.o"
                    run("clang","-arch",arch,opt,"-c",root/folder/src,"-o",obj,check=True)
                    main_c=build/"main.c"
                    main_c.write_text("int main(void){return 0;}")
                    linked=build/"named"
                    run("clang","-arch",arch,main_c,obj,"-o",linked,check=True)
                    stripped=build/"stripped"
                    run("strip","-o",stripped,linked,check=True)
                    # Only the scorer sees the symbol oracle. Both analyses
                    # receive the same linked text at identical addresses.
                    nm=run("nm","-n",linked,check=True).stdout.decode()
                    oracle={name:int(addr,16) for addr,name in re.findall(r"^([0-9a-fA-F]+) [Tt] _(\S+)$",nm,re.M) if name!="_mh_execute_header"}
                    stripped_symbols=run("nm","-n",stripped,check=True).stdout.decode().splitlines()
                    if any(line.split()[-1:] == ["_"+name] for name in panel for line in stripped_symbols):
                        raise ValueError("Oracle symbol survived stripping")
                    for mode,path in [("object",obj),("named",linked),("stripped",stripped)]:
                        if not selected("mode",mode): continue
                        data=json.loads(run(cli,path,"auto","0","65536",check=True).stdout)
                        funcs=data["functions"]
                        by_name={f["name"]:f for f in funcs}
                        by_pc={int(f["address"],16):f for f in funcs}
                        inventory=dict(project=project,arch=arch,opt=opt,mode=mode,functions=len(funcs),
                                       ceiling=data["info"]["instructionLimitReached"],panel=len(panel))
                        if mode!="object":
                            entries=set(oracle.values())
                            inventory.update(symbolEntries=len(entries),matchedEntries=len(entries & by_pc.keys()))
                        report["inventory"].append(inventory)
                        for name,contract in panel.items():
                            if not selected("name",name): continue
                            fn=by_name.get("_"+name) if mode=="object" else by_pc.get(oracle[name])
                            result=score(fn,name,contract,arch,build,obj,folder,project,replay.get("case"))
                            row=dict(project=project,arch=arch,opt=opt,mode=mode,name=name,**result)
                            report["rows"].append(row)
                            if row["status"]=="wrong-result":
                                regressions=a.out.parent/(a.out.stem+"-regressions")
                                regressions.mkdir(exist_ok=True)
                                print(json.dumps(row),flush=True)
                                filename="-".join((project,arch,opt[1:],mode,name))+".json"
                                (regressions/filename).write_text(json.dumps(row,indent=2)+"\n")
    report["coverage"]=source_coverage(report["rows"])
    report["counts"]={mode:dict(Counter(r["status"] for r in report["rows"] if r["mode"]==mode))
                      for mode in {r["mode"] for r in report["rows"]}}
    report["partialReasons"]={mode:dict(Counter(r["blocker"]["kind"] for r in report["rows"]
                                if r["mode"]==mode and r["status"]=="partial")) for mode in sorted(report["counts"])}
    report["reasonFrequency"]={mode:dict(Counter(r["blocker"]["reason"] for r in report["rows"]
                                if r["mode"]==mode and r["status"]=="partial").most_common()) for mode in sorted(report["counts"])}
    if a.compare:
        previous=json.loads(a.compare.read_text())
        if previous["compiler"]!=report["compiler"] or previous["projects"]!=report["projects"]:
            p.error("Comparison requires the same compiler and project hashes")
        def key(row): return tuple(row[k] for k in ("project","arch","opt","mode","name"))
        before={key(row):row for row in previous["rows"]}
        changes=[]
        for row in report["rows"]:
            old=before.get(key(row))
            if old is None: p.error("Missing comparison case "+str(key(row)))
            fields=("status","blocker")
            if any(old.get(k)!=row.get(k) for k in fields):
                changes.append({k:row[k] for k in ("project","arch","opt","mode","name")} |
                               {"before":{k:old[k] for k in fields if k in old},
                                "after":{k:row[k] for k in fields if k in row}})
        report["comparison"]={"baselineEngine":previous["engine_sha256"],"compared":len(report["rows"]),"changes":changes}
    a.out.write_text(json.dumps(report,indent=2)+"\n")
    print(report["counts"],flush=True)
    if a.replay and (len(report["rows"])!=1 or report["rows"][0]["status"]!="validated"):return 1
    return int(any(row["status"]=="wrong-result" for row in report["rows"]))
if __name__=="__main__": raise SystemExit(main())
