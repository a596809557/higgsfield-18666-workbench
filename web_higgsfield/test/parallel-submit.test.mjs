import {test} from "node:test";
import assert from "node:assert/strict";
import {allocateFree, createBatch, selectable} from "../parallel-submit.mjs";
const draft = i => ({id:String(i), status:"待提交", model:"kling_4_5_preview", execution:"import"});
const local = (n=4) => ({id:"A",status:"ok",email:"a@example.test",freeGensMap:{kling_4_5_preview:n}});
function fixture(n=4, amount=4, refresh=async a=>{a.freeCheckedAt=new Date().toISOString()}) {
  const tasks = Array.from({length:n},(_,i)=>draft(i));
  const state={tasks,accounts:[local(amount)],runningTasks:new Set(),submitQueue:[]};
  const calls=[];
  const batch=createBatch({state,refresh,save:async()=>{},run:async t=>{ calls.push(t.id); await new Promise(()=>{}); },
    active:t=>!!t.taskId||state.runningTasks.has(t.id), allowed:()=>true, canUseFree:()=>true, log:()=>{}});
  return {state,calls,batch,tasks};
}
test("four different accounts start four tasks before any completes",async()=>{
  const {batch,calls,state}=fixture();
  for(const id of ["B","C","D"]) state.accounts.push({...local(),id,email:id+"@example.test"});
  assert.deepEqual(await batch.submit(batch.summary().ids),{ok:true,started:4,held:0});
  assert.equal(state.runningTasks.size,4); assert.equal(calls.length,4);
});
test("busy account is excluded; two idle accounts can each submit one job",async()=>{
  const {state,tasks,batch,calls}=fixture(4,2);
  Object.assign(tasks[0],{status:"queued",accountId:"A",taskId:"already-accepted"});
  for(const id of ["B","C"]) state.accounts.push({...local(),id,email:id+"@example.test"});
  for(const t of tasks.slice(1)){t.status="任务排队";state.submitQueue.push(t.id);}
  assert.deepEqual(await batch.submit(batch.summary().ids),{ok:true,started:2,held:1});
  assert.deepEqual(calls,["1","2"]); assert.deepEqual(state.submitQueue,[]);
  assert.deepEqual(tasks.slice(1,3).map(t=>t.accountId),["B","C"]);
  assert.equal(tasks[0].taskId,"already-accepted"); assert.equal(tasks[3].status,"待提交");
});
test("per-account cap includes other active models",()=>{
  const pending=Array.from({length:4},(_,i)=>draft(i)), active=[{...draft(5),accountId:"A"}];
  assert.equal(allocateFree(pending,[local(2)],active,()=>true).filter(r=>r.account).length,0);
  active[0].model="other";
  assert.equal(allocateFree(pending,[local(9)],active,()=>true).filter(r=>r.account).length,0);
  assert.equal(allocateFree(pending,[local(9)],[],()=>true).filter(r=>r.account).length,1);
});
test("ineligible, failed, ambiguous and complete jobs stay out",()=>{
  for(const fields of [{execution:"credits"},{execution:"web"},{execution:"firefox"},{autoSubmit:true},
                       {status:"失败"},{status:"需核对"},
                       {taskId:"job"},{deleted:true},{output:"ok"}])
    assert.equal(selectable({...draft(1),...fields},new Set()),false);
});
test("stale, failed or empty quota never authorizes submission",async()=>{
  for(const refresh of [async()=>{},async()=>{throw Error("test")},async a=>{a.freeCheckedAt=new Date().toISOString();a.quotaError="offline"}]){
    const {batch,calls}=fixture(2,3,refresh);
    assert.equal((await batch.submit(batch.summary().ids)).held,2); assert.equal(calls.length,0);
  }
  const {batch,calls}=fixture(2,0);
  assert.equal(batch.summary().accountCount,0);
  await assert.rejects(batch.submit(["0","1"]),{status:409});
  assert.equal(calls.length,0);
});
test("duplicate batch is rejected and deleted rows are skipped",async()=>{
  let release;
  const {batch,tasks,state,calls}=fixture(3,3,a=>new Promise(done=>{release=()=>{a.freeCheckedAt=new Date().toISOString();done()}}));
  const first=batch.submit(["0","1"]); await Promise.resolve();
  await assert.rejects(batch.submit(["1"]),{status:409}); tasks[0].deleted=true; release(); await first;
  assert.deepEqual(calls,["1"]); assert.deepEqual(batch.summary().ids,["2"]); assert.equal(state.runningTasks.size,1);
});
test("invalid selection and missing account are atomic",async()=>{
  const {batch,state,calls}=fixture();
  await assert.rejects(batch.submit(["1","1"]),{status:409});
  await assert.rejects(batch.submit(["1","unknown"]),{status:409});
  state.accounts=[]; await assert.rejects(batch.submit(["1"]),{status:409}); assert.equal(calls.length,0);
});
