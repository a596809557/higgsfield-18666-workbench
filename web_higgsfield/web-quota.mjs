import path from "node:path";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { isOfficialId, LoginError } from "./official-cli.mjs";
import { applyQuotaResponse } from "./account-quota.mjs";

const origin = "https://higgsfield.ai";
const profile = origin + "/zh/me/settings";
const video = origin + "/zh/ai/video";
const home = path.join(process.env.LOCALAPPDATA || homedir(), "HiggsfieldWeb", "web");
const failure = (message) => new LoginError("web", message);

export function isQuotaUrl(value) {
  try {
    const url = new URL(value);
    return ["https://fnf-api-gw.higgsfield.ai", origin].includes(url.origin)
      && /^\/(?:fnf\/)?user\/free-gens\/v2\/?$/.test(url.pathname);
  } catch { return false; }
}

// Only consume the free-count response sent to this window by the website.
// No page credentials, browser headers or other responses are exported.
export async function readCounters(response) {
  if (!isQuotaUrl(response.url()) || !response.ok() || response.request().method() !== "GET") return;
  const snapshot = {};
  applyQuotaResponse(snapshot, await response.json());
  return snapshot;
}

async function launch(id) {
  const { chromium } = await import("./vendor/playwright-core/index.mjs");
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launchPersistentContext(path.join(home, id.slice(9)), {
        channel, headless: false, viewport: null, acceptDownloads: false,
      });
    } catch (error) {
      if (!/executable|distribution|not found|doesn't exist/i.test(error.message)) break;
    }
  }
  throw failure("无法打开官网窗口。请确认 Chrome 或 Edge 已安装，并关闭该账号上次的同步窗口。");
}

async function openSettings(page) {
  await page.goto(profile, { waitUntil: "domcontentloaded", timeout: 45_000 });
}

async function verify(page, email, report, signal) {
  await openSettings(page);
  const deadline = Date.now() + 300_000;
  let navigating = false;
  for (;;) {
    if (page.isClosed() || signal.aborted) throw failure("已取消网页同步。");
    if (Date.now() >= deadline) throw failure("官网登录超时，请重新同步。");
    const url = new URL(page.url());
    if (url.origin === origin && /\/me\/settings\/?$/.test(url.pathname)) {
      const displayed = await page.getByRole("button", { name: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }).allTextContents();
      const emails = displayed.map((value) => value.trim().toLowerCase()).filter(Boolean);
      if (emails.includes(email.toLowerCase())) return;
      if (emails.length) throw failure("官网邮箱和所选账号不一致。请在弹出的窗口切换账号后重新同步。");
      navigating = false;
    } else if (url.origin === origin && !navigating &&
      await page.getByRole("button", { name: /账户菜单|账号菜单|account menu/i }).isVisible().catch(() => false)) {
      navigating = true;
      await openSettings(page);
      continue;
    }
    report("请在弹出的官网窗口登录此邮箱，登录后将自动核对账号。");
    await delay(1200, undefined, { signal });
  }
}

export function createWebSync(save, open = launch) {
  const windows = new Map();
  const jobs = new Map();
  const feedback = new Map();

  async function disconnect(id) {
    jobs.get(id)?.abort();
    feedback.delete(id);
    const context = windows.get(id);
    windows.delete(id);
    if (context) await context.close().catch(() => {});
  }

  async function start(account, task = null) {
    if (!account || !isOfficialId(account.id)) throw failure("未找到已关联的账号。");
    const { id, email } = account;
    if (jobs.has(id)) throw failure("正在核对官网账号，请先完成登录或取消同步。");
    const controller = new AbortController();
    const { signal } = controller;
    jobs.set(id, controller);
    const report = (message, error = false) => {
      if (jobs.get(id) === controller) feedback.set(id, { message, error });
    };
    report("正在打开官网并核对邮箱…");
    let settings, editor;
    let snapshot;
    const capture = async (response) => {
      try {
        const data = await readCounters(response);
        if (data) snapshot = data;
      } catch { /* An unrecognized result must not overwrite a saved balance. */ }
    };
    try {
      let context = windows.get(id);
      if (!context) {
        context = await open(id);
        if (signal.aborted) { await context.close(); return; }
        windows.set(id, context);
        context.on("close", () => { if (windows.get(id) === context) windows.delete(id); });
      }
      settings = context.pages().find((p) => p.url() === "about:blank") || await context.newPage();
      settings.on("response", capture);
      await settings.bringToFront();
      await verify(settings, email, report, signal);
      signal.throwIfAborted();
      report("邮箱已核对，正在同步网页免费次数…");
      editor = await context.newPage();
      editor.on("response", capture);
      const target = new URL(video);
      if (task) target.searchParams.set("model", task.model);
      await editor.goto(target.href, { waitUntil: "domcontentloaded", timeout: 45_000 });
      if (task) await editor.bringToFront();
      if (!settings.isClosed()) await settings.close().catch(() => {});
      const deadline = Date.now() + 25_000;
      while (!snapshot && !editor.isClosed() && Date.now() < deadline) await delay(400, undefined, { signal });
      signal.throwIfAborted();
      if (snapshot) await save(account, snapshot);
      if (task) {
        const prompt = editor.getByRole("textbox", { name: /提示词|prompt/i }).first();
        let filled = false;
        if (new URL(editor.url()).origin === origin && await prompt.isVisible().catch(() => false)) {
          const empty = await prompt.evaluate((el) => !(el.value || el.innerText || "").trim()).catch(() => false);
          if (empty) filled = await prompt.fill(task.prompt, { timeout: 3500 }).then(() => true, () => false);
        }
        report((snapshot ? "网页次数已更新。" : "本次官网未返回次数。") +
          (filled ? "已填入提示词。" : "请使用队列里的「复制提示词」。") + "请核对模型、素材与费用后在官网确认。");
      } else if (snapshot) {
        report("网页免费次数已同步。");
        await editor.close().catch(() => {});
      } else {
        throw failure("本次官网未返回模型次数，已保留原记录。完成登录或验证后请重试。");
      }
      return { synced: Boolean(snapshot) };
    } catch (error) {
      const message = signal.aborted ? "已取消网页同步。" : error instanceof LoginError ? error.message :
        "官网窗口已关闭或加载失败，已保留上次的额度。请重新同步。";
      report(message, true);
      throw failure(message);
    } finally {
      settings?.off("response", capture);
      editor?.off("response", capture);
      if (jobs.get(id) === controller) jobs.delete(id);
    }
  }

  return {
    start, disconnect,
    status(id) { return { webSyncing: jobs.has(id), webSync: feedback.get(id) || null }; },
    cancel(id) { jobs.get(id)?.abort(); },
  };
}
