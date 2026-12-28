import { randomUUID } from "node:crypto";
import { isOfficialId, LoginError, readSummary, runCli } from "./official-cli.mjs";

export const creditModels = ["kling_4_5_preview", "muse_video_2_0", "happy_wan"];
const fail = (msg) => new LoginError("generation", msg);
const referenceId = /^[\w][\w-]{2,150}$/;

export function modelArgs(task) {
  if (!creditModels.includes(task.model)) throw fail("该模型暂未在官方 CLI 开放，请改用官网确认。");
  if (!/^(9:16|16:9|1:1|4:3|3:4|21:9)$/.test(task.ratio) || !/^\d{1,2}$/.test(task.duration)) throw fail("请检查比例和时长。");
  if (!String(task.prompt).trim() || /^\s*--/.test(task.prompt)) throw fail("请检查提示词，不能以 -- 开头。");
  const args = [task.model, "--prompt", task.prompt, "--duration", String(task.duration), "--aspect-ratio", task.ratio];
  if (task.model !== "muse_video_2_0") args.push("--resolution", task.resolution.toLowerCase());
  if (task.model === "kling_4_5_preview" && task.resolution === "480P") args.push("--draft", "true");
  return args;
}

function jobId(reply) {
  const row = reply?.jobs?.[0] ?? reply?.data?.[0] ?? reply?.data ?? reply?.[0] ?? reply;
  const id = row?.job_id ?? row?.id ?? row?.job?.id ?? row?.job_set_id;
  if (typeof id !== "string" || !referenceId.test(id)) throw fail("未确认任务编号，请到官网核对生成记录，避免重复扣费。");
  return id;
}

export function officialTasks(assetFor, run = runCli) {
  const quotes = new Map();
  const approvals = new Map();
  async function checkAccount(task) {
    if (!isOfficialId(task.accountId)) throw fail("请指定授权账号。");
    const summary = await readSummary(run, task.accountId);
    if (summary.email !== task.accountEmail) throw fail("登录账号已变化，请重新选择账号。");
    return summary;
  }

  async function price(accountId, args) {
    const data = await run(accountId, ["generate", "cost", ...args, "--json"]);
    const value = data?.credits;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw fail("无法确认积分价格，已停止提交。");
    return value;
  }

  async function quote(task) {
    const args = modelArgs(task);
    const summary = await checkAccount(task);
    for (const kind of ["image", "audio", "video"]) {
      const ids = task[kind + "s"] || [];
      for (const [index, id] of ids.entries()) {
        if (task.deleted) throw fail("任务已删除。");
        const entry = assetFor(id);
        if (entry?.kind !== kind || !entry.asset?.path) throw fail("任务素材已缺失，请重新选择。");
        const upload = await run(task.accountId, ["upload", "create", entry.asset.path, "--json"]);
        const ref = upload?.id ?? upload?.upload_id ?? upload?.media_id ?? upload?.data?.id;
        if (typeof ref !== "string" || !referenceId.test(ref)) throw fail("官方未返回素材编号，已停止提交。");
        const frames = task.model === "kling_4_5_preview" && task.klingMode === "frames" && kind === "image";
        args.push(frames ? (index === 0 ? "--start-image" : "--end-image") : "--" + kind, ref);
      }
    }
    const credits = await price(task.accountId, args);
    const token = randomUUID();
    const expires = Date.now() + 120_000;
    quotes.set(task.id, { token, expires, accountId: task.accountId, credits, args });
    const timer = setTimeout(() => {
      if (quotes.get(task.id)?.token === token) quotes.delete(task.id);
    }, 120_000);
    timer.unref();
    return { token, credits, balance: summary.credits };
  }

  function approve(task, token) {
    const q = quotes.get(task.id);
    if (!q || q.token !== token || q.expires < Date.now() || q.accountId !== task.accountId) {
      throw fail("请先预估并确认本次积分费用。");
    }
    quotes.delete(task.id);
    approvals.set(task.id, q);
  }

  async function submit(task) {
    const q = approvals.get(task.id);
    approvals.delete(task.id);
    if (!q || q.accountId !== task.accountId) throw fail("提交授权已失效，请重新确认费用。");
    const summary = await checkAccount(task);
    const credits = await price(task.accountId, q.args);
    if (credits !== q.credits) throw fail("价格已变化，请重新确认费用。");
    if (summary.credits == null || credits > summary.credits) throw fail("积分不足或余额未知，未提交任务。");
    if (task.deleted || task.taskId) throw fail("任务已删除或已提交。");
    try {
      return jobId(await run(task.accountId, ["generate", "create", ...q.args, "--json"]));
    } catch {
      throw fail("未能确认提交结果。请先检查官网生成记录，程序不会自动重发。");
    }
  }

  async function get(id, key) {
    if (!referenceId.test(key)) throw fail("任务编号无效。");
    const data = await run(id, ["generate", "get", key, "--json"]);
    const row = data?.jobs?.[0] ?? data?.data ?? data?.[0] ?? data;
    const result = row?.result_url ?? row?.results?.[0]?.url ?? row?.output_url;
    if (typeof result === "string" && result.startsWith("https://")) {
      return { status: "completed", results: { raw: { url: result } } };
    }
    // Internal polling only: let the same diagnostic filter handle CLI errors.
    return { ...row, status: row?.status, results: row?.results || row?.result || {} };
  }

  return { quote, approve, submit, get, forget(id) { quotes.delete(id); approvals.delete(id); } };
}
