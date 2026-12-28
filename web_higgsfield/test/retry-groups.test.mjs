import test from "node:test";
import assert from "node:assert/strict";
import {defaults,selectAccount,beginAttempt,clearRetry,scheduleTransient,transientUploadReason,
  scheduleBusy,scheduleConfirmedFailure,retryableGenerationFailure,definiteRejection,isWaitingRetry,nextWake} from "../queue-policy.mjs";
import {selectable} from "../parallel-submit.mjs";

const make=(id,n=2)=>({id,email:id+"@example.test",status:"ok",freeGensMap:{video:n}});
const start=()=>({id:"t",model:"video",status:"提交中",execution:"import"});
const context={canUseFree:()=>true,checking:()=>false,active:()=>false,now:1000};
const wait=(task,account)=>scheduleTransient(task,account,defaults,"图片 2/2 上传异常（HTTP 520）",1000);

test("initial account plus three distinct retry accounts with three attempts each",()=>{
  const pool=[make("a",3),make("b",9),make("c",7),make("d",1)];
  let t=start(), account=pool[0];
  const sequence=[account.id];
  for(let i=0;i<9;i++) {
    assert.equal(wait(t,account),true);
    t=JSON.parse(JSON.stringify(t));
    assert.equal(t.retryCount,i);
    assert.equal(t.retryLimit,9);
    assert.equal(t.retryGroup,Math.floor(i/3)+2);
    assert.equal(t.retryWithin,i%3+1);
    assert.equal(isWaitingRetry(t),true);
    assert.equal(selectable(t,new Set()),false);
    assert.equal(nextWake([t],[],new Set(),1000),60000);
    t.status="任务排队";
    assert.equal(nextWake([t],["t"],new Set(),1000),null);
    const choice=selectAccount(pool,t,{...context,now:t.retryAt});
    account=choice.account;
    beginAttempt(t,account);
    assert.equal(t.retryAt,undefined);
    assert.equal(t.retryCount,i+1);
    sequence.push(account.id);
  }
  assert.deepEqual(sequence,["a","b","b","b","c","c","c","d","d","d"]);
  assert.equal(wait(t,account),false);
  assert.equal(t.status,"重试失败");
  assert.equal(t.retryCount,9);
  assert.equal(isWaitingRetry(t),false);
  assert.equal(t.retryAccounts.length,4);
  assert.equal(nextWake([t],[],new Set(),1000),null);
  clearRetry(t);
  assert.equal(Object.keys(t).some(k=>k.startsWith("retry")),false);
});

test("no alternate: never reuse a duplicate email, unavailable, unchecked, blocked or zero-quota account",()=>{
  const t=start(),a=make("a");
  wait(t,a);
  const pool=[a,{...make("alias",20),email:" A@Example.TEST "},make("b",0),
    {...make("c"),status:"invalid"},{...make("d"),blockedModels:{video:true}},{...make("e"),status:"unchecked"}];
  const none=selectAccount(pool,t,context);
  assert.equal(none.wait,false);assert.match(none.reason,/没有其他/);
  const busy=make("new");
  const delayed=selectAccount([...pool,busy],t,{...context,active:x=>x===busy});
  assert.equal(delayed.wait,true);
  busy.busyUntil=8000;
  assert.equal(selectAccount([...pool,busy],t,context).wakeAt,8000);
  assert.equal(t.retryCount,0);
  assert.equal(selectAccount([...pool,busy],t,{...context,now:8001}).account,busy);
});

test("only transient upload failures are eligible; no human verification, quota, local I/O or authorization retries",()=>{
  for(const status of [408,500,502,503,504,520,524]) {
    assert.equal(transientUploadReason(new Error("图片上传失败 HTTP "+status)),"HTTP "+status);
  }
  for(const code of ["ECONNRESET","EAI_AGAIN","ETIMEDOUT","UND_ERR_SOCKET"]) {
    assert.ok(transientUploadReason({cause:{code}}));
  }
  for(const message of ["fetch failed","Failed to fetch","页面请求失败","浏览器代理请求超时"]) {
    assert.ok(transientUploadReason(new Error(message)));
  }
  for(const message of ["HTTP 400","HTTP 401","HTTP 402","HTTP 403","HTTP 404","HTTP 413","HTTP 429",
    "HTTP 500 turnstile_required","HTTP 503 captcha","HTTP 520 not_enough_credits","HTTP 500 content_policy",
    "HTTP 500 concurrent_jobs_limit","HTTP 503 DataDome","ENOENT: no such file"]) {
    assert.equal(transientUploadReason(new Error(message)),"",message);
  }
});

test("off, accepted, cancelled, paid and manual tasks cannot trigger new submissions",()=>{
  const a=make("a"),t=start();
  assert.equal(scheduleTransient(t,a,{...defaults,maxRetries:0},"HTTP 520"),false);
  assert.equal(t.retryLimit,0);assert.equal(t.retryAt,undefined);
  for(const field of [{deleted:true},{taskId:"job"},{output:"video"},{execution:"credits"},{execution:"web"},{execution:"firefox"}]){
    const row={...start(),...field};
    assert.equal(wait(row,a),false);assert.equal(scheduleBusy(row,a,defaults,null),false);
    assert.equal(row.retryAt,undefined);
  }
  const row=start();wait(row,a);clearRetry(row);
  assert.equal(nextWake([row],[],new Set(),9000),null);
});

test("longer server delay takes precedence; busy failures share the same three-account budget",()=>{
  const a=make("a"),b=make("b"),c=make("c"),d=make("d"),t=start();
  assert.equal(scheduleTransient(t,a,defaults,"HTTP 503",1000,93),true);
  assert.equal(t.retryAt,94000);
  let account=a;
  const pool=[a,b,c,d];
  for(let i=0;i<9;i++){
    const choice=selectAccount(pool,t,{...context,now:200000});
    account=choice.account;
    beginAttempt(t,account);
    if(i<8) assert.equal(scheduleBusy(t,account,defaults,{retryAfter:90},100000),true);
  }
  assert.equal(scheduleBusy(t,account,defaults,{retryAfter:90},200000),false);
  assert.equal(t.status,"重试失败");assert.equal(t.retryAt,undefined);
  assert.equal(t.retryCount,9);assert.equal(account.busyUntil,290000);
});

test("busy and transfer errors share the nine-attempt ceiling without identity reuse",()=>{
  const t=start(),pool=[make("a",3),make("b",8),make("c",6),make("d",4)];
  let a=pool[0];
  for(let i=0;i<9;i++){
    const busy=i%3===1;
    if(busy){
      assert.equal(scheduleBusy(t,a,defaults,{retryAfter:90},1000),true);
      assert.equal(t.retryAt,91000);
      if(t.retryWithin>1) assert.equal(selectAccount(pool,t,context).wait,true);
    }else assert.equal(wait(t,a),true);
    const choice=selectAccount(pool,t,{...context,now:200000});
    if(busy && t.retryWithin>1) assert.equal(choice.account,a);
    a=choice.account;
    beginAttempt(t,a);
  }
  assert.equal(t.retryCount,9);
  assert.equal(wait(t,a),false);
  assert.equal(scheduleBusy(t,a,defaults,{},200000),false);
  assert.equal(t.retryAt,undefined);
});

test("confirmed remote failures may retry only after the accepted job is terminal",()=>{
  const a=make("a"),b=make("b"),t={...start(),taskId:"failed-job"};
  assert.equal(scheduleConfirmedFailure(t,a,defaults,"生成失败。请重试。",1000),true);
  assert.equal(t.taskId,undefined);
  assert.equal(t.lastFailedTaskId,"failed-job");
  assert.equal(t.retryGroup,2);
  assert.equal(t.status,"生成异常，等待重试");
  assert.equal(isWaitingRetry(t),true);
  assert.equal(selectAccount([a,b],t,{...context,now:t.retryAt}).account,b);
  assert.equal(scheduleConfirmedFailure({...start(),taskId:"job",execution:"credits"},a,defaults,"失败"),false);
  assert.equal(scheduleConfirmedFailure({...start(),taskId:"job",output:"video"},a,defaults,"失败"),false);
  const off={...start(),taskId:"job"};
  assert.equal(scheduleConfirmedFailure(off,a,{...defaults,maxRetries:0},"失败"),false);
  assert.equal(off.taskId,"job");
  assert.equal(off.retryAt,undefined);
  assert.equal(retryableGenerationFailure({provider_status:"failed",message:"生成失败"}),true);
  for(const status of ["nsfw","blocked","rejected","cancelled","canceled"])
    assert.equal(retryableGenerationFailure({provider_status:status}),false);
  assert.equal(retryableGenerationFailure({provider_status:"failed",message:"内容被安全系统标记。"}),false);
  assert.equal(retryableGenerationFailure({provider_code:"content_policy"}),false);
});

test("account blocked is a definite rejection and switches to a different account",()=>{
  const a=make("a"),b=make("b"),t=start();
  const rejection=definiteRejection(new Error('HTTP 423: {"error_type":"account_blocked"}'));
  assert.equal(rejection.blocked,true);
  a.status="invalid";
  assert.equal(scheduleTransient(t,a,defaults,rejection.reason,1000,0,
    {skipAccount:rejection.blocked}),true);
  assert.equal(selectAccount([a,b],t,{...context,now:t.retryAt}).account,b);
  for(const message of ["HTTP 400: invalid request","HTTP 422: invalid input"])
    assert.equal(definiteRejection(new Error(message))?.blocked,false);
  for(const message of ["HTTP 429: rate limit","HTTP 500: server error",
    "HTTP 403: captcha required","HTTP 400: content_policy","fetch failed"])
    assert.equal(definiteRejection(new Error(message)),null);
});

test("quota rejection skips the exhausted account and selects another identity",()=>{
  const a=make("a"),b=make("b"),c=make("c"),t=start();
  assert.equal(scheduleTransient(t,a,defaults,"额度被拒",1000,0,{skipAccount:true}),true);
  assert.equal(selectAccount([a,b,c],t,{...context,now:t.retryAt}).account,b);
  beginAttempt(t,b);
  assert.equal(scheduleTransient(t,b,defaults,"额度被拒",1000,0,{skipAccount:true}),true);
  assert.equal(t.retryGroup,3);
  assert.equal(selectAccount([a,b,c],t,{...context,now:t.retryAt}).account,c);
});
