import {createHash} from "node:crypto";

export const defaults = Object.freeze({maxRetries:9, intervalSeconds:60});
const delays = [5,10,20];
const retryAccounts = 3;
const maxAccounts = retryAccounts + 1; // original account plus three distinct retry accounts
const maxAttempts = retryAccounts * delays.length;

// Keep the retry affinity stable across restarts and duplicate account imports.
function accountKey(account) {
  const name=String(account.email || "").trim().toLowerCase();
  return createHash("sha256").update(name || String(account.id)).digest("hex");
}

export function parsePolicy(value) {
  const {maxRetries,intervalSeconds}=value ?? {};
  if(!Number.isInteger(maxRetries) || maxRetries<0 || maxRetries>maxAttempts ||
     !Number.isInteger(intervalSeconds) || intervalSeconds<10 || intervalSeconds>3600) return null;
  return {maxRetries,intervalSeconds};
}

export function sameAccount(task,account) {
  return !!(task.accountId && task.accountId===account.id) ||
    !!(task.accountEmail && account.email && task.accountEmail.trim().toLowerCase()===account.email.trim().toLowerCase());
}

const quotaAliases = {
  hf_mult_motion_control: ["hf_mult_motion_control","ai_influencer_motion_control","ai_influencer_replace_object"],
  seedance_2_6: ["seedance_2_6","seedance_2_6_flash"],
  seedance_2_6_flash: ["seedance_2_6","seedance_2_6_flash"],
};

export function freeQuota(account, model) {
  const keys=quotaAliases[model] || [model];
  return Math.max(0,...keys.map(key=>{
    const n=account?.freeGensMap?.[key];
    return Number.isSafeInteger(n) && n>=0 ? n : 0;
  }));
}

export function fitsFree(account,task,canUseFree) {
  return account.status==="ok" && !account.lastError && !account.quotaError &&
    !account.blockedModels?.[task.model] && freeQuota(account,task.model)>0 && canUseFree(account,task);
}

export function selectAccount(accounts,task,{active,checking,canUseFree,now=Date.now()}) {
  let busy=false, verifying=false, cooldown=Infinity;
  const available=[];
  const used=task.retryAt && task.retryAccounts;
  const switching=used && task.retryGroup>used.length;
  for (const account of accounts) {
    if(account.status==="invalid" || account.lastError) continue;
    if(used?.length) {
      const key=accountKey(account);
      if(switching ? used.includes(key) : used.at(-1)!==key) continue;
    }
    if(checking(account)) { verifying=true; continue; }
    if(!fitsFree(account,task,canUseFree)) continue;
    if(account.busyUntil>now) { cooldown=Math.min(cooldown,account.busyUntil);continue; }
    if(active(account)) {busy=true;continue;}
    available.push(account);
  }
  available.sort((a,b)=>freeQuota(b,task.model)-freeQuota(a,task.model) || (a.lastUsedAt||0)-(b.lastUsedAt||0));
  if(available.length) return {account:available[0]};
  if(busy || verifying || Number.isFinite(cooldown)) return {wait:true,
    reason:busy?"有额度的账号正在生成，空闲后自动分配":verifying?"正在核对账号额度":"有额度的账号正在冷却",
    wakeAt:Number.isFinite(cooldown)?cooldown:0};
  if(used?.length) return {wait:false,reason:switching ?
    `已重试 ${task.retryCount} 次，没有其他符合条件的账号，已停止重试。${task.error || ""}` :
    "本轮账号已不可用或额度尚未核实，已停止重试。请刷新账号额度。"};
  return {wait:false,reason:"没有可用的模型免费次数，或额度尚未核实。请刷新账号额度后再提交。"};
}

export function clearRetry(task) {
  for(const key of ["retryCount","retryAt","retryLimit","retryInterval","queueReason","waitUntil",
    "retryAccounts","retryGroup","retryWithin","retryKind","busyRetries"]) delete task[key];
}
export function beginAttempt(task,account) {
  if(task.retryAt) {
    if(task.retryGroup>task.retryAccounts?.length) task.retryAccounts.push(accountKey(account));
    if(task.retryKind==="busy") task.busyRetries=(task.busyRetries||0)+1;
    task.retryCount=(task.retryCount||0)+1;
  }
  delete task.retryAt;
  delete task.queueReason;
  delete task.waitUntil;
}

// Only call this classifier during material transfer, never on an uncertain
// create-job response. Keep signed URLs and raw upstream responses out of state.
export function transientUploadReason(error) {
  const msg=String(error?.message || "");
  if(quotaDenied(msg) || /captcha|datadome|turnstile|banned|concurrent_jobs_limit|rate_limit_reached|人机验证|登录失效|content_policy|moderation|nsfw/i.test(msg)) return "";
  const status=Number(error?.status || msg.match(/\bHTTP\s+(\d{3})\b/i)?.[1]);
  if(status) return status===408 || (status>=500 && status<=599) ? `HTTP ${status}` : "";
  const code=error?.cause?.code || error?.code;
  if(error?.name==="TimeoutError" || /^(ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|UND_ERR_(CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET))$/.test(code) ||
    /^(?:TypeError:\s*)?(fetch failed|Failed to fetch|页面请求失败|浏览器代理请求超时|FETCH_ERROR)(?:$|[:：\s])/i.test(msg))
    return "网络中断或超时";
  return "";
}

// A received 4xx response definitively rejects this create request. Network
// errors, timeouts and 5xx responses may have created a job; never resubmit
// those without first reconciling the provider job list.
export function definiteRejection(error) {
  const text=String(error?.message || "");
  const status=Number(error?.status || text.match(/\bHTTP\s+(\d{3})\b/i)?.[1]);
  if(!Number.isInteger(status) || status<400 || status>499 || status===408 || status===429 ||
     /captcha|datadome|turnstile|人机验证|content[_ -]?policy|moderation|nsfw|内容被安全系统标记/i.test(text))
    return null;
  const blocked=status===423 && /account_blocked/i.test(text);
  return {
    status,blocked,
    reason:blocked ? "平台已限制该账号（HTTP 423 account_blocked）" :
      `平台明确拒绝本次请求（HTTP ${status}）`,
  };
}

function canRetry(task) {
  return !task.deleted && !task.taskId && !task.output && (!task.execution || task.execution==="import");
}

export function scheduleTransient(task,account,policy,reason,now=Date.now(),retryAfter=0,{skipAccount=false}={}) {
  if(!canRetry(task) || !reason) return false;
  const count=task.retryCount||0;
  task.retryCount=count;
  task.retryKind="transient";
  task.retryLimit=policy.maxRetries;
  task.retryAccounts ??= [accountKey(account)];
  // The original account is excluded. Three other identities get at most
  // three attempts each, including the first attempt on that identity.
  const move=skipAccount || task.retryAccounts.length===1 ||
    (task.retryWithin||0)>=delays.length;
  const nextGroup=task.retryAccounts.length+(move ? 1 : 0);
  if(count>=task.retryLimit || nextGroup>maxAccounts) {
    delete task.retryAt;
    task.status="重试失败";
    task.error=reason+(task.retryLimit ? `，已重试 ${count} 次，已停止自动提交。` : "，自动重试已关闭。");
    return false;
  }
  task.retryGroup=nextGroup;
  task.retryWithin=move ? 1 : (task.retryWithin||0)+1;
  task.retryInterval=Math.max(policy.intervalSeconds,delays[task.retryWithin-1],
    Number.isFinite(retryAfter)?Math.ceil(retryAfter):0);
  task.retryAt=now+task.retryInterval*1000;
  task.status="提交前异常，等待重试";
  task.error=reason;
  task.accountId="";
  task.accountEmail="";
  return true;
}
export function scheduleConfirmedFailure(task,account,policy,reason,now=Date.now()) {
  if(!account || task.deleted || !task.taskId || task.output || task.execution!=="import") return false;
  const failedId=task.taskId;
  delete task.taskId;
  const scheduled=scheduleTransient(task,account,policy,reason,now);
  if(scheduled) {
    task.lastFailedTaskId=failedId;
    task.status="生成异常，等待重试";
  }
  else task.taskId=failedId;
  return scheduled;
}
export function retryableGenerationFailure(failure) {
  const marker=`${failure?.provider_status||""} ${failure?.provider_code||""} ${failure?.message||""}`;
  return !/\b(nsfw|moderation|content[_ -]?policy|blocked|rejected|cancelled|canceled)\b|违规|审核未通过|内容政策|内容被安全系统标记/i.test(marker);
}
export function scheduleBusy(task,account,policy,error,now=Date.now()) {
  if(!canRetry(task)) return false;
  const suggested=Number(error?.retryAfter ?? String(error?.message || "").match(/retry[-_ ]after["']?\s*[:=]\s*["']?(\d+)/i)?.[1]);
  const delay=Math.max(policy.intervalSeconds, Number.isFinite(suggested)&&suggested>0 ? Math.ceil(suggested) : 0);
  const until=now+delay*1000;
  account.busyUntil=Math.max(account.busyUntil||0,until);
  const pending=scheduleTransient(task,account,policy,"平台限制并发或请求频率",now,delay);
  if(!pending) return false;
  task.retryKind="busy";
  task.status="账号忙，等待重试";
  return true;
}

export function isWaitingRetry(task) {
  return Number.isSafeInteger(task.retryAt) && task.retryAt>0 && !task.taskId && !task.output && !task.deleted &&
    ["账号忙，等待重试","提交前异常，等待重试","生成异常，等待重试","任务排队"].includes(task.status) && (!task.execution || task.execution==="import");
}
export function quotaDenied(message) {
  return /free_generation_not_allowed|not_enough_credits|insufficient[_ ]credits|no[_ ]free[_ ]generations|积分不足|免费额度不足/i.test(message);
}
export function nextWake(tasks,queued,running,now) {
  let earliest=Infinity;
  for(const t of tasks) {
    if(t.deleted || t.taskId || t.output || running.has(t.id)) continue;
    if(isWaitingRetry(t) && !queued.includes(t.id)) earliest=Math.min(earliest,t.retryAt);
    if(queued.includes(t.id) && t.waitUntil>0) earliest=Math.min(earliest,t.waitUntil);
  }
  return Number.isFinite(earliest)?Math.min(2147483000,Math.max(1,earliest-now)):null;
}
