import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createGateway } from "../../OpenAI-API/gateway.mjs";

// Isolated workbench with a synthetic account held on cooldown. Queueing is real;
// no external upload, generation or paid operation can start.
test("OpenAI model list and ordered uploads against isolated workbench",async t=>{
  const temp=await mkdtemp(join(tmpdir(),"hf-models-"));
  await writeFile(join(temp,"accounts.json"),JSON.stringify({accounts:[{
    id:"test-cooldown",email:"test@example.invalid",status:"ok",
    freeGensMap:Object.fromEntries(["kling_4_5_preview","muse_video_2_0","seedance_2_6",
      "seedance_2_6_flash","cameo","happy_wan","animation_studio_video",
      "hf_mult_motion_control","muse_image_2_0"].map(id=>[id,id==="happy_wan"?0:10])),
    busyUntil:Date.now()+600000
  }]}));

  const probe=createServer().listen(0,"127.0.0.1");
  await once(probe,"listening");
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const app=spawn(process.execPath,[join(import.meta.dirname,"../server.mjs")],{
    cwd:temp,windowsHide:true,stdio:"ignore",
    env:{...process.env,HIGGSFIELD_DATA_DIR:temp,HIGGSFIELD_WEB_PORT:String(port),
      HIGGSFIELD_GATEWAY_PORT:"0",HIGGSFIELD_ROOT:temp,HIGGSFIELD_DOWNLOAD_DIR:temp}
  });

  const key=randomUUID(),gateway=createGateway(key,port);
  gateway.listen(0,"127.0.0.1");
  await once(gateway,"listening");
  t.after(async()=>{
    await new Promise(ok=>gateway.close(ok));
    if(app.exitCode===null){const wait=once(app,"exit");app.kill();await wait}
    await rm(temp,{recursive:true,force:true,maxRetries:3});
  });
  const base="http://127.0.0.1:"+gateway.address().port;
  const headers={authorization:"Bearer "+key};
  const get=p=>fetch(base+p,{headers});
  const post=(path,data)=>fetch(base+path,data instanceof FormData?{method:"POST",headers,body:data}
    :{method:"POST",headers:{...headers,"content-type":"application/json"},body:JSON.stringify(data)});
  const state=async()=>(await fetch("http://127.0.0.1:"+port+"/api/state")).json();
  const model="kling_4_5_preview",prompt="test";
  await t.test("metadata matches all live model specs and leaves auth in place",async()=>{
    assert.equal((await fetch(base+"/v1/models")).status,401);
    let response;
    for(let n=0;n<50;n++){
      assert.equal(app.exitCode,null);
      response=await get("/v1/models");
      if(response.ok)break;
      await response.body.cancel();await sleep(100);
    }
    assert.equal(response.status,200);
    const catalog=await response.json(),me=await(await get("/api/v1/me")).json();
    assert.equal(catalog.object,"list");
    assert.deepEqual(catalog.data.map(m=>m.id),me.videoModels.map(m=>m.id));
    assert.equal(catalog.data.length,9);
    const workbench=await state();
    assert.equal(Object.keys(workbench.models).length,10);
    assert.equal(workbench.models.muse_image_2_0.output,"image");
    assert.ok(!catalog.data.some(m=>m.id==="muse_image_2_0"));
    for(const m of catalog.data){
      const spec=me.videoModels.find(s=>s.id===m.id);
      assert.equal(m.name,spec.name);assert.equal(m.owned_by,"higgsfield");assert.equal(m.object,"model");
      assert.equal(m.referenceImage,true);
      assert.equal(m.minReferenceImages,["cameo","hf_mult_motion_control"].includes(m.id)?1:0);
      assert.equal(m.minReferenceVideos,m.id==="hf_mult_motion_control"?1:0);
      assert.deepEqual(m.durations,Array.from({length:spec.maxDuration-spec.minDuration+1},(_,i)=>i+spec.minDuration));
      assert.deepEqual(m.qualities,spec.resolutions.map(q=>q.toLowerCase()));
      assert.deepEqual(m.ratios,["9:16","16:9"]);
      assert.equal(m.sizes.length,2*m.qualities.length);
      for(const size of m.sizes)assert.ok(m.qualities.includes(Math.min(...size.split("x").map(Number))+"p"));
    }
    const k=catalog.data.find(m=>m.id===model);
    assert.deepEqual(k.sizes,["480x854","854x480"]);assert.equal(k.maxReferenceImages,10);
    assert.equal(k.durations.length,43);
  });
  const part=i=>Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),Buffer.alloc(280000,i)]);
  const form=(n,invalid=false)=>{
    const f=new FormData();
    for(const [k,v] of Object.entries({model,prompt,size:"854x480",seconds:"45"}))f.set(k,v);
    for(let i=0;i<n;i++)f.append(["input_reference","input_reference","images[]","image[]","input_reference[]"][i%5],
      new Blob([invalid&&i===n-1?"bad":part(i)],{type:"image/png"}),"r"+i+".png");
    return f;
  };
  await t.test("single, first/last, and 3 to 10 reference images stay separate and ordered",async()=>{
    for(const n of [1,2,3,10]){
      const r=await post("/v1/videos",form(n));
      assert.equal(r.status,200);
      const v=await r.json(),s=await state(),task=s.tasks.at(-1);
      assert.equal(v.id,"video_"+task.id);assert.equal(v.requires_action,null);
      assert.equal(task.autoSubmit,true);assert.equal(task.status,"任务排队");
      assert.equal(task.ratio,"16:9");assert.equal(task.duration,"45");assert.equal(task.images.length,n);
      assert.equal(task.klingMode,n>2?"reference":"frames");
      for(const [i,id] of task.images.entries()){
        const asset=s.assets.image.find(a=>a.id===id);
        assert.ok((await readFile(asset.path)).equals(part(i)));
      }
    }
  });
  await t.test("reject bad count, size, file, mixed sources and missing required ref before storing",async()=>{
    const before=await state(),mixed=form(1),wrong=form(1),duplicate=form(1);
    mixed.append("image_ids","[]");wrong.set("size","1920x1080");duplicate.append("seconds","4");
    for(const [body,status] of [[form(11),400],[form(2,true),415],[mixed,400],[wrong,400],[duplicate,400],
      [{model:"cameo",prompt},400],[{model,prompt:"x".repeat(262144)},413]]){
      const r=await post("/v1/videos",body);assert.equal(r.status,status);await r.body.cancel();
    }
    const after=await state();
    assert.equal(before.assets.image.length,after.assets.image.length);
    assert.equal(before.tasks.length,after.tasks.length);
  });
  await t.test("JSON image_ids, FRAME and chat retain their original protocols",async()=>{
    const ids=(await state()).tasks.at(-1).images;
    for(const [path,body] of [["/v1/videos",{model,prompt,image_ids:ids}],
      ["/api/v1/videos",{model,prompt,media:ids}],["/v1/chat/completions",{model,messages:[{role:"user",content:prompt}]}]]){
      const r=await post(path,body);assert.equal(r.status,200);await r.body.cancel();
      const s=await state();assert.ok(s.tasks.every(t=>t.status==="任务排队"&&t.autoSubmit&&!t.taskId));
      if(body.prompt)assert.deepEqual(s.tasks.at(-1).images,ids);
    }
  });
  await t.test("FRAME idempotency replays one automatically queued task",async()=>{
    const before=(await state()).tasks.length;
    const idempotency=randomUUID();
    const input={model,prompt,duration:5,resolution:480,ratio:"16:9"};
    const send=()=>fetch(base+"/api/v1/videos",{method:"POST",
      headers:{...headers,"content-type":"application/json","Idempotency-Key":idempotency},
      body:JSON.stringify(input)});
    const first=await send(),firstBody=await first.json();
    const second=await send(),secondBody=await second.json();
    assert.equal(first.status,200);assert.equal(second.status,200);
    assert.equal(firstBody.task_id,secondBody.task_id);
    assert.equal(firstBody.status,"queued");assert.equal(firstBody.requires_action,null);
    assert.equal((await state()).tasks.length,before+1);
  });
  await t.test("untrusted direct calls cannot turn on automatic submission",async()=>{
    const before=(await state()).tasks.length;
    const response=await fetch("http://127.0.0.1:"+port+"/api/tasks",{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({model,prompt,autoSubmit:true})});
    assert.equal(response.status,403);await response.body.cancel();
    assert.equal((await state()).tasks.length,before);
  });
  await t.test("same-origin workbench tasks enter the free queue without a second submit click",async()=>{
    const workbench="http://127.0.0.1:"+port;
    const before=(await state()).tasks.length;
    const response=await fetch(workbench+"/api/tasks",{
      method:"POST",headers:{"content-type":"application/json","origin":workbench,
        "x-workbench-action":"ui-auto-submit"},
      body:JSON.stringify({model:"animation_studio_video",prompt,autoSubmit:true})});
    assert.equal(response.status,200);await response.body.cancel();
    const created=(await state()).tasks.at(-1);
    assert.equal((await state()).tasks.length,before+1);
    assert.equal(created.autoSubmit,true);
    assert.equal(created.execution,"import");
    assert.equal(created.status,"任务排队");
    assert.ok(!created.taskId);
  });
  await t.test("no free quota fails instead of waiting for a manual click",async()=>{
    const response=await post("/v1/videos",{model:"happy_wan",prompt,seconds:"2",size:"480x854"});
    assert.equal(response.status,200);
    const created=await response.json();
    let current;
    for(let i=0;i<30;i++){
      current=await(await get("/v1/videos/"+created.id)).json();
      if(current.status==="failed")break;
      await sleep(20);
    }
    assert.equal(current.status,"failed");
    assert.equal(current.requires_action,null);
    assert.equal((await state()).tasks.at(-1).status,"提交失败");
  });
});
