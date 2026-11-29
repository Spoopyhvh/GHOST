// The only grant in this test belongs to our temporary registry.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Client} from "@modelcontextprotocol/client";
import {StdioClientTransport} from "@modelcontextprotocol/client/stdio";
const resources=path.resolve(process.env.GHOST_TEST_RESOURCES??"dist/GHOST.app/Contents/Resources");
const store=fs.mkdtempSync(path.join(os.tmpdir(),"eclipse-compact-"));
const env={...process.env,GHOST_STORE:store};
const admin=(...args)=>execFileSync(path.join(resources,"ghost-project"),args,{env,encoding:"utf8"}).trim();
const c=new Client({name:"eclipse-local-check",version:"1"});
try{
 const id=admin("save","fixtures/lua-bytecode/lua-5.4.8-open-tuples.luac","lua");
 await c.connect(new StdioClientTransport({command:path.join(resources,"GhostMCP"),args:["--profile","compact"],env}));
 const names=(await c.listTools()).tools.map(t=>t.name).sort();
 assert.equal(names.length,8);
 const request=(name,args)=>c.callTool({name:"ghost_"+name,arguments:{project:id,...args}});
 const evidence=()=>request("evidence",{refs:["luasource:f2"]});
 assert((await evidence()).isError);
 admin("grant",id);
 const a=await request("analyze",{targets:["f2"]});
 assert(!a.isError);assert.match(a.content[0].text,/luasource:f2/);
 const r=await evidence();assert(!r.isError,r.content[0].text);
 assert.match(r.content[0].text,/return v0, arg1\(arg2\)/);
 assert.match(r.content[0].text,/definitions/);
 admin("revoke",id);assert((await evidence()).isError);
 console.log(JSON.stringify({tools:names,analysisBytes:Buffer.byteLength(a.content[0].text),sourceEvidenceBytes:Buffer.byteLength(r.content[0].text),deniedBeforeGrant:true,deniedAfterRevocation:true}));
}finally{await c.close();fs.rmSync(store,{recursive:true,force:true});}
