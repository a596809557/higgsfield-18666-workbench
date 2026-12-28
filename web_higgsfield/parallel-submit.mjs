import {clearRetry, fitsFree, freeQuota, sameAccount} from "./queue-policy.mjs";
// A batch can run in parallel across accounts, never across models of one account.
export const PARALLEL_LIMIT = 1;

export function selectable(task, running) {
  return (!task.execution || task.execution === "import") && !task.autoSubmit && !task.deleted && !task.output &&
    !task.taskId && !task.retryAt && !running.has(task.id) && ["待提交", "任务排队", "重试失败"].includes(task.status);
}

export function allocateFree(tasks, accounts, active, canUseFree) {
  const claimed=[...active];
  const slots=accounts.filter(a=>a.status==="ok" && !a.quotaError && !a.lastError);
  return tasks.map(task => {
    const candidates=slots.filter(a=>fitsFree(a,task,canUseFree));
    const account=candidates.filter(a=>!(a.busyUntil>Date.now()) && !claimed.some(t=>sameAccount(t,a)))
      .sort((a,b)=>freeQuota(b,task.model)-freeQuota(a,task.model) || (a.lastUsedAt||0)-(b.lastUsedAt||0))[0];
    if(!account) return {task,reason:!slots.length?"未能核实免费次数，请刷新账号额度后重试":
      candidates.length?"有额度的账号正在使用或冷却，请稍后再提交":"当前没有可用的免费次数，请核对模型和参数"};
    claimed.push({accountId:account.id,accountEmail:account.email});
    return {task,account};
  });
}

export function holdFree(task, reason) {
  task.status = "待提交";
  task.error = reason;
  task.accountId = "";
  task.accountEmail = "";
  task.freeOnly = true;
}

export function createBatch({state, refresh, save, run, allowed, active, canUseFree, log}) {
  let checking = false;
  const pending = () => state.tasks.filter(t => allowed(t) && selectable(t,state.runningTasks));
  const pool = (tasks) => state.accounts.filter(a => ["ok","unchecked"].includes(a.status) && !(a.busyUntil>Date.now()) &&
    !state.tasks.some(t=>active(t) && sameAccount(t,a)) &&
    tasks.some(t=>!a.blockedModels?.[t.model] && (a.freeGensMap?.[t.model]==null || freeQuota(a,t.model)>0)));
  const summary = () => ({
    ids:pending().map(t=>t.id), checking, accountCount:pool(pending()).length, limit:PARALLEL_LIMIT,
  });

  async function submit(ids) {
    if (checking) throw Object.assign(new Error("上一批正在核对免费次数。"), {status:409});
    const wanted = new Set(Array.isArray(ids) ? ids : []);
    const tasks = pending().filter(t => wanted.has(t.id));
    if (!tasks.length || tasks.length !== wanted.size || tasks.length !== ids.length)
      throw Object.assign(new Error("任务列表已变化，请刷新后再确认。"), {status:409});
    if (!pool(tasks).length) throw Object.assign(new Error("没有符合条件的空闲账号。请刷新模型额度或等正在运行的任务结束。"), {status:409});
    checking = true;
    // Claim every selected row synchronously before the first await. Existing queue
    // dispatch, a second tab and single-submit must not race the quota check.
    state.submitQueue = state.submitQueue.filter(id => !wanted.has(id));
    for (const t of tasks) {
      clearRetry(t);
      t.freeOnly = true;
      t.status = "核对免费次数";
      t.error = "";
    }
    const claimed = [];
    let launched = false;
    try {
      await save();
      const start = Date.now();
      const verified = await Promise.all(pool(tasks).map(async a => {
        try {
          await refresh(a);
          if (a.status === "ok" && !a.quotaError && !a.lastError && Date.parse(a.freeCheckedAt) >= start) return a;
        } catch { /* stale or missing quota is not authorization to spend credits */ }
        return null;
      }));
      const accounts = verified.filter(a => a && state.accounts.includes(a) && a.status === "ok");
      const valid = tasks.filter(t => !t.deleted && state.tasks.includes(t) && t.status === "核对免费次数");
      const plan = allocateFree(valid, accounts, state.tasks.filter(active), canUseFree);
      for (const {task,account,reason} of plan) {
        if (!account) { holdFree(task,reason); continue; }
        task.status = "并行提交中";
        task.accountId = account.id;
        task.accountEmail = account.email;
        state.runningTasks.add(task.id);
        claimed.push({task,account});
      }
      await save();
      let started = 0;
      for (const {task,account} of claimed) {
        if (task.deleted || !state.tasks.includes(task) || !state.accounts.includes(account)) {
          state.runningTasks.delete(task.id);
          if (!task.deleted) holdFree(task,"账号已变更，请重新确认");
          continue;
        }
        started++;
        run(task,account).catch(async () => {
          state.runningTasks.delete(task.id);
          if (task.deleted) return;
          task.status = "需核对";
          task.error = "提交状态未知，请先核对平台记录。";
          await save();
        }).catch(() => log("并行任务状态保存失败，请核对平台记录。"));
      }
      launched = true;
      const held = valid.filter(t => !t.deleted && t.status === "待提交").length;
      log(`并行提交 · 仅免费：开始 ${started} 条，保留待提交 ${held} 条。`);
      await save();
      return {ok:true,started,held};
    } finally {
      if (!launched) {
        for (const t of tasks) {
          if (t.deleted) continue;
          state.runningTasks.delete(t.id);
          holdFree(t,"无法保存批次，未提交，请检查本地存储");
        }
      }
      checking = false;
    }
  }
  return {submit,summary};
}
