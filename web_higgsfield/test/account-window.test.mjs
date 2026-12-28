import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {EventEmitter} from "node:events";
import {tmpdir} from "node:os";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import {makeLauncher,accountWindows} from "../account-window.mjs";

const items=[{id:"file-id",email:"one@example.test"},{id:"ff-2",email:"two@example.test",source:"firefox"}];
const [a,b]=items;
async function setup(t) {
  const calls=[];
  let handler;
  const svc=createServer((req,res)=>handler(req,res));
  await new Promise(r=>svc.listen(0,"127.0.0.1",r));
  const port=svc.address().port;
  handler=accountWindows(()=>items,{port,launch:async acc=>{calls.push(acc.id);return {mode:"dedicated",first:true};}});
  t.after(()=>{svc.closeAllConnections();svc.close();});
  const base="http://127.0.0.1:"+port;
  const post=(data,h={})=>fetch(base+"/api/account-window",{method:"POST",
    headers:{"Content-Type":"application/json",Origin:base,"X-Workbench-Action":"open-account-window",...h},
    body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
  return {post,calls};
}
test("open requires the live account, loopback origin and explicit UI action",async t=>{
  const {post,calls}=await setup(t);
  const payload={id:a.id,action:"open"};
  assert.equal((await post(payload,{Origin:"https://example.test"})).status,403);
  assert.equal((await post(payload,{"X-Workbench-Action":"other"})).status,403);
  assert.equal((await post({...payload,id:"removed"})).status,410);
  assert.equal((await post({...payload,url:"about:blank"})).status,400);
  assert.equal((await post({...payload,profile:"../../bad"})).status,400);
  assert.equal((await post({...payload,local:true}).then(r=>r.json())).mode,"local");
  assert.deepEqual(calls,[]);
  assert.equal((await post(payload).then(r=>r.json())).mode,"dedicated");
  assert.deepEqual(calls,[a.id]);
});
test("only a matching connected window can acknowledge the open request",async t=>{
  const {post,calls}=await setup(t);
  const wait=post({id:b.id,action:"wait"});
  await post({id:a.id,action:"open"});
  const opened=post({id:b.id,action:"open"});
  const {mode,ticket}=await (await wait).json();
  assert.equal(mode,"show");
  assert.equal((await post({id:a.id,action:"result",ticket,ok:true})).status,409);
  assert.equal((await post({id:b.id,action:"open"})).status,409);
  assert.equal((await post({id:b.id,action:"result",ticket,ok:true})).status,200);
  assert.equal((await (await opened).json()).mode,"connected");
  assert.deepEqual(calls,[a.id]);
});
test("a changed login fails closed, without opening another profile",async t=>{
  const {post,calls}=await setup(t);
  const wait=post({id:b.id,action:"wait"});
  await post({id:"missing",action:"open"});
  const opened=post({id:b.id,action:"open"});
  const {ticket}=await (await wait).json();
  await post({id:b.id,action:"result",ticket,ok:false});
  assert.equal((await opened).status,409);
  assert.deepEqual(calls,[]);
});
test("the native launcher isolates emails, reuses a directory, never passes identity to the website",async t=>{
  const base=await mkdtemp(path.join(tmpdir(),"account-open-test-"));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const calls=[];
  const start=(exe,args)=>{
    const child=new EventEmitter();
    child.unref=()=>{};
    calls.push({args,child});
    queueMicrotask(()=>child.emit("spawn"));
    return child;
  };
  const open=makeLauncher({base,executable:process.execPath,start});
  assert.deepEqual(await open(a),{mode:"dedicated",first:true});
  assert.equal((await open(a)).mode,"running");
  assert.equal(calls.length,1);
  calls[0].child.emit("exit",0);
  assert.equal((await open({...a,id:"other",email:"ONE@example.test"})).first,false);
  assert.equal((await open(b)).first,true);
  assert.equal(calls[0].args[3],calls[1].args[3]);
  assert.notEqual(calls[0].args[3],calls[2].args[3]);
  assert.equal(path.dirname(calls[0].args[3]),base);
  assert.equal(calls[0].args.at(-1),"https://higgsfield.ai/de/me/settings");
  assert.equal(calls[0].args.join(" ").includes("@"),false);
});
