import test from "node:test";
import assert from "node:assert/strict";
import {parsePolicy, defaults, beginAttempt, clearRetry, scheduleBusy, scheduleTransient, isWaitingRetry, nextWake, sameAccount, selectAccount, quotaDenied, freeQuota} from "../queue-policy.mjs";
import {allocateFree,selectable} from "../parallel-submit.mjs";
const account=(id,n=1)=>({id,email:id+"@example.test",status:"ok",credits:99,freeGensMap:{a:n,b:2}});
const task=()=>({id:"t",model:"a",execution:"import",status:"提交中"});
const ctx={active:()=>false,checking:()=>false,canUseFree:()=>true,now:10000};
test("retry settings reject unsafe values; zero explicitly disables automatic retries",()=>{
  assert.deepEqual(parsePolicy(defaults),defaults);
  for (const v of [0,-1,1,9,3601,10.5,"60"]) assert.equal(parsePolicy({maxRetries:1,intervalSeconds:v}),null);
  for (const v of [-1,11,1.5,"2",null]) assert.equal(parsePolicy({maxRetries:v,intervalSeconds:60}),null);
  const a=account("one"),t=task();
  assert.equal(scheduleBusy(t,a,{maxRetries:0,intervalSeconds:60},null,10000),false);
  assert.equal(t.retryAt,undefined);assert.equal(a.busyUntil,70000);
});
test("retry is bounded, counts actual new attempts, honors a longer server delay and survives JSON",()=>{
  const pool=["one","two","three","four"].map(id=>account(id));
  let a=pool[0];
  let t=task();
  for(let i=0;i<9;i++){
    const now=10000+90000*i;
    assert.equal(scheduleBusy(t,a,defaults,new Error("HTTP 429 Retry-After: 90"),now),true);
    t=JSON.parse(JSON.stringify(t));
    assert.equal(t.retryCount,i);assert.equal(t.retryAt,now+90000);
    assert.equal(nextWake([t],[],new Set(),now),90000);
    assert.equal(isWaitingRetry(t),true);
    assert.equal(selectable(t,new Set()),false);
    a=selectAccount(pool,t,{...ctx,now:t.retryAt}).account;
    assert.ok(a);
    beginAttempt(t,a);assert.equal(t.retryCount,i+1);
  }
  assert.equal(scheduleBusy(t,a,defaults,null,820000),false);
  assert.equal(t.status,"重试失败");assert.equal(t.retryAt,undefined);
  assert.equal(nextWake([t],[],new Set(),820000),null);
});
test("account-level busy status covers other models and same email, including duplicate records",()=>{
  const a=account("one",9),b=account("two",1),active={accountId:"elsewhere",accountEmail:"ONE@example.test",model:"b"};
  assert.equal(selectAccount([a,b],task(),{...ctx,active:q=>sameAccount(active,q)}).account,b);
  assert.equal(allocateFree([task()],[a,b],[active],()=>true)[0].account,b);
  b.busyUntil=50000;
  const c=selectAccount([a,b],task(),{...ctx,active:q=>sameAccount(active,q)});
  assert.equal(c.wait,true);assert.equal(c.wakeAt,50000);
});
test("no quota is never an implicit credit payment; stale, blocked or invalid entries never qualify",()=>{
  for(const fields of [{freeGensMap:null},{freeGensMap:{a:0}},{status:"invalid"},{lastError:"login"},{quotaError:"missing"},{blockedModels:{a:true}}]){
    const a={...account("one"),...fields};
    assert.equal(selectAccount([a],task(),ctx).wait,false);
    assert.equal(allocateFree([task()],[a],[],()=>true)[0].account,undefined);
  }
  assert.equal(selectAccount([account("one")],task(),{...ctx,canUseFree:()=>false}).wait,false);
});
test("shared model quota aliases are recognized without adding their counters together",()=>{
  const a={...account("one"),freeGensMap:{ai_influencer_replace_object:2,
    ai_influencer_motion_control:3,seedance_2_6:1,seedance_2_6_flash:1}};
  assert.equal(freeQuota(a,"hf_mult_motion_control"),3);
  assert.equal(freeQuota(a,"seedance_2_6_flash"),1);
  assert.equal(selectAccount([a],{...task(),model:"hf_mult_motion_control"},ctx).account,a);
  assert.equal(freeQuota(a,"animation_studio_video"),0);
});
test("quota rejection blocks the denied model and switches to another account",()=>{
  const a=account("one"),b=account("two"),t=task();
  assert.ok(quotaDenied("HTTP 402 not_enough_credits"));assert.ok(quotaDenied("free_generation_not_allowed"));
  a.blockedModels={a:true};
  assert.equal(scheduleTransient(t,a,defaults,"免费额度被拒",10000,0,{skipAccount:true}),true);
  assert.equal(selectAccount([a,b],t,{...ctx,now:t.retryAt}).account,b);
  assert.equal(selectAccount([a],{...task(),model:"b"},ctx).account,a);
  assert.equal(t.status,"提交前异常，等待重试");
});
test("cancel, deletion, accepted and downloaded jobs cannot be restarted by a timer",()=>{
  const t=task();
  scheduleBusy(t,account("one"),defaults,null,10000);
  for(const extra of [{taskId:"accepted"},{output:"done"},{deleted:true},{execution:"credits"},{status:"已完成"}]){
    assert.equal(isWaitingRetry({...t,...extra}),false);
    assert.equal(nextWake([{...t,...extra}],[],new Set(),11000),null);
  }
  clearRetry(t);assert.equal(nextWake([t],[],new Set(),11000),null);
});
