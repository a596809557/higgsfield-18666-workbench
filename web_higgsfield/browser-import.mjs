import path from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const SITE = "https://higgsfield.ai";
const SETTINGS = SITE + "/zh/me/settings";
const QUOTA_URL = "https://fnf-api-gw.higgsfield.ai/fnf/user/free-gens/v2";
const PROFILE_ROOT = path.join(process.env.LOCALAPPDATA || homedir(), "HiggsfieldWeb", "LoginImports");
const COOKIE_ORDER = [
  "__client", "__session", "__session_FQWayshe", "__client_uat", "__client_uat_FQWayshe",
  "cf_clearance", "__cf_bm", "datadome", "hf_version_key", "hf_clerk_proxy",
  "hf_clerk_observed", "clerk_active_context", "$$__device-id", "hf_locale",
];

const fail = (message) => Object.assign(new Error(message), { public: true });

export function decodeSession(token) {
  try {
    const part = String(token || "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(part, "base64").toString("utf8"));
  } catch {
    return {};
  }
}

function isHiggsfieldCookie(cookie) {
  return /(^|\.)higgsfield\.ai$/i.test(String(cookie?.domain || ""));
}

function portableCookie(cookie) {
  const rawDomain = String(cookie.domain || "");
  const domain = rawDomain.replace(/^\./, "");
  const expires = Number(cookie.expires ?? cookie.expirationDate);
  const hasExpiry = Number.isFinite(expires) && expires > 0;
  const sameSite = { Lax: "lax", Strict: "strict", None: "no_restriction" }[cookie.sameSite]
    || String(cookie.sameSite || "unspecified").toLowerCase();
  return {
    domain,
    expirationDate: hasExpiry ? expires : null,
    hostOnly: !rawDomain.startsWith("."),
    httpOnly: Boolean(cookie.httpOnly),
    name: String(cookie.name || ""),
    path: String(cookie.path || "/"),
    sameSite,
    secure: Boolean(cookie.secure),
    session: !hasExpiry,
    storeId: "0",
    value: String(cookie.value ?? ""),
    url: `${cookie.secure ? "https" : "http"}://${domain}`,
  };
}

function cleanFreeGens(value) {
  const out = {};
  const items = Array.isArray(value?.items) ? value.items : [];
  for (const item of items) {
    const key = String(item?.job_set_type || "");
    const count = Number(item?.counter);
    if (/^[a-z0-9][a-z0-9_.-]{0,98}$/i.test(key) && Number.isSafeInteger(count) && count >= 0) out[key] = count;
  }
  return Object.keys(out).length ? out : null;
}

export function buildCaptureDocument(cookies, { freeGens = null, userAgent = "", capturedAt = Date.now() } = {}) {
  const list = (Array.isArray(cookies) ? cookies : []).filter(isHiggsfieldCookie);
  const session = list.find((cookie) => cookie.name === "__session")
    || list.find((cookie) => String(cookie.name || "").startsWith("__session"));
  if (!session) throw fail("登录完成后仍未读到 Higgsfield 会话，请刷新官网页面后重试。");
  const payload = decodeSession(session.value);
  const email = String(payload.email || "").trim().toLowerCase();
  const sessionId = String(payload.sid || "").trim();
  if (!sessionId) throw fail("Higgsfield 会话格式无法识别，请退出官网后重新登录。");

  const rank = new Map(COOKIE_ORDER.map((name, index) => [name, index]));
  const saved = list.map(portableCookie).sort((a, b) =>
    (rank.get(a.name) ?? COOKIE_ORDER.length) - (rank.get(b.name) ?? COOKIE_ORDER.length)
    || a.name.localeCompare(b.name));
  const document = {
    email,
    session_id: sessionId,
    captured_at: Number(capturedAt),
    cookies: saved,
  };
  const quota = cleanFreeGens(freeGens);
  if (quota) document.free_gens = quota;
  if (userAgent) document.user_agent = String(userAgent);
  return document;
}

async function openBrowser(profileDir) {
  const { chromium } = await import("./vendor/playwright-core/index.mjs");
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launchPersistentContext(profileDir, {
        channel,
        headless: false,
        viewport: null,
        acceptDownloads: false,
      });
    } catch (error) {
      if (!/executable|distribution|not found|doesn't exist/i.test(String(error?.message || ""))) break;
    }
  }
  throw fail("无法打开登录窗口，请确认 Chrome 或 Edge 已安装。");
}

async function readQuota(page, token) {
  try {
    const result = await page.evaluate(async ({ url, value }) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(url, {
          headers: { Authorization: "Bearer " + value },
          credentials: "include",
          signal: controller.signal,
        });
        if (!response.ok) return null;
        return await response.json();
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }, { url: QUOTA_URL, value: token });
    return cleanFreeGens(result) ? result : null;
  } catch {
    return null;
  }
}

async function removeProfile(base, target) {
  const root = path.resolve(base);
  const resolved = path.resolve(target);
  if (path.dirname(resolved) !== root) return;
  await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 }).catch(() => {});
}

export async function captureBrowserLogin(report, signal, {
  open = openBrowser,
  profileRoot = PROFILE_ROOT,
  timeoutMs = 300_000,
} = {}) {
  const profileDir = path.join(path.resolve(profileRoot), randomUUID());
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  let context;
  const abort = () => { if (context) void context.close().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    report("opening", "正在打开独立登录窗口…");
    context = await open(profileDir);
    signal.throwIfAborted();
    let page = context.pages().find((item) => item.url() === "about:blank") || await context.newPage();
    await page.goto(SETTINGS, { waitUntil: "domcontentloaded", timeout: 45_000 });
    report("waiting", "请在弹出的窗口手动登录 Higgsfield。识别成功后会自动生成 JSON 并导入。");
    const deadline = Date.now() + timeoutMs;
    let session;
    let cookies;
    for (;;) {
      signal.throwIfAborted();
      if (Date.now() >= deadline) throw fail("等待登录超时，请重新点击登录。");
      cookies = await context.cookies();
      session = cookies.find((cookie) => isHiggsfieldCookie(cookie) && cookie.name === "__session");
      const payload = decodeSession(session?.value);
      if (session && payload.sid) break;
      await delay(1000, undefined, { signal });
    }

    const higgsfieldPage = [...context.pages()].reverse().find((item) => {
      try { return new URL(item.url()).origin === SITE; } catch { return false; }
    });
    if (higgsfieldPage) page = higgsfieldPage;
    else {
      page = await context.newPage();
      await page.goto(SETTINGS, { waitUntil: "domcontentloaded", timeout: 45_000 });
    }
    report("capturing", "登录已识别，正在读取账号与免费次数并生成兼容 JSON…");
    const [freeGens, userAgent] = await Promise.all([
      readQuota(page, session.value),
      page.evaluate(() => navigator.userAgent || "").catch(() => ""),
    ]);
    cookies = await context.cookies();
    const document = buildCaptureDocument(cookies, { freeGens, userAgent });
    const safeEmail = (document.email || "higgsfield-account").replace(/[^a-z0-9@._-]+/gi, "_");
    return {
      name: `${safeEmail}.json`,
      text: JSON.stringify(document, null, 2),
      email: document.email,
    };
  } catch (error) {
    if (signal.aborted) throw fail("已取消浏览器登录导入。");
    if (error?.public) throw error;
    throw fail("登录窗口已关闭或加载失败，请重新点击登录。");
  } finally {
    signal.removeEventListener("abort", abort);
    if (context) await context.close().catch(() => {});
    await removeProfile(profileRoot, profileDir);
  }
}

function publicError(error) {
  const text = String(error?.message || "登录导入失败，请重试。");
  return text.replace(/eyJ[a-zA-Z0-9._-]+/g, "[已隐藏]").slice(0, 240);
}

export function createBrowserImport(onImport, { capture = captureBrowserLogin } = {}) {
  let snapshot = { phase: "idle", active: false, message: "" };
  let controller = null;
  let running = null;
  const report = (phase, message) => { snapshot = { phase, active: true, message }; };

  async function start() {
    if (controller) return state();
    controller = new AbortController();
    const current = controller;
    report("opening", "正在准备独立登录窗口…");
    running = (async () => {
      try {
        const captured = await capture(report, current.signal);
        current.signal.throwIfAborted();
        report("importing", "JSON 已生成，正在自动导入账号池…");
        const result = await onImport(captured);
        snapshot = {
          phase: "connected",
          active: false,
          message: `已自动导入 ${result.email || captured.email || "Higgsfield 账号"}。`,
          email: result.email || captured.email || "",
          added: Number(result.added || 0),
          updated: Number(result.updated || 0),
        };
      } catch (error) {
        snapshot = current.signal.aborted
          ? { phase: "idle", active: false, message: "已取消浏览器登录导入。" }
          : { phase: "error", active: false, message: publicError(error) };
      } finally {
        if (controller === current) controller = null;
        if (running) running = null;
      }
    })();
    return state();
  }

  function cancel() {
    controller?.abort();
    if (controller) snapshot = { phase: "canceling", active: true, message: "正在关闭登录窗口…" };
    return state();
  }

  function state() {
    return { ...snapshot };
  }

  return { start, cancel, state };
}
