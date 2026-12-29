import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { generationFailure } from "./job-failure.mjs";
import { exportAccountBackup, rememberImport } from "./account-backup.mjs";
import { accountHealthSummary, banMarker, isUnavailableAccount } from "./public/account-health.js";
import { applyQuotaResponse, quotaMap } from "./account-quota.mjs";
import { createBatch, holdFree } from "./parallel-submit.mjs";
import { defaults, parsePolicy, fitsFree, freeQuota, sameAccount, selectAccount, clearRetry, beginAttempt,
  scheduleBusy, scheduleTransient, scheduleConfirmedFailure, retryableGenerationFailure, transientUploadReason, definiteRejection, isWaitingRetry, nextWake, quotaDenied } from "./queue-policy.mjs";
import { EXTRA_MODELS, buildExtraPayload, isImageTask, outputFileType } from "./model-extras.mjs";
import { MAGI_MODEL, buildMagiPayload } from "./magi-model.mjs";
import { officialAccounts } from "./official-accounts.mjs";
import { firefoxAccounts, isFirefoxId } from "./firefox-accounts.mjs";
import { accountWindows } from "./account-window.mjs";
import { localKeyManager } from "./local-key.mjs";
import { createUpdater } from "./update-manager.mjs";
import { config as deliveryConfig, createDelivery, rangedFile } from "./workbench-transfer.mjs";
import { createWebSync } from "./web-quota.mjs";
import { createBrowserImport } from "./browser-import.mjs";
import { browserLaunchArgs, powershellLiteral, shouldActivateBrowser } from "./browser-window-policy.mjs";
import { officialTasks, creditModels } from "./official-tasks.mjs";
import { isOfficialId, LoginError } from "./official-cli.mjs";
import { readFile, writeFile, mkdir, stat, readdir, copyFile, open, rename, unlink } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.HIGGSFIELD_ROOT || path.resolve(__dirname, "..");
const PROCESS_CWD = process.env.HIGGSFIELD_PROCESS_CWD || ROOT;
const PUBLIC = path.join(__dirname, "public");
const quickEntry = new URL("../../Firefox-DE/Quick-Launch.mjs", import.meta.url);
let quickLauncher;
const DATA_DIR = process.env.HIGGSFIELD_DATA_DIR || path.join(__dirname, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const DOWNLOAD_DIR = process.env.HIGGSFIELD_DOWNLOAD_DIR || path.join(ROOT, "下载视频");
const BROWSER_API = path.join(ROOT, "higgsfield_browser_api.mjs");
const CAPTURE_SCRIPT = path.join(ROOT, "cdp_capture_higgsfield.mjs");
const ACCOUNT_API = path.join(ROOT, "higgsfield_account_api.mjs");
const TURNSTILE_POPUP = path.join(ROOT, "higgsfield_turnstile_popup.mjs");
const TURNSTILE_SITEKEY = "0x4AAAAAAECZc_NDMiIk3vPg";
const TURNSTILE_ACTION = "turnstile-spin-v1";
const TURNSTILE_POPUP_TITLE = "Higgsfield 人机验证";
const HIGGSFIELD_API_BASE = "https://fnf-api-gw.higgsfield.ai/fnf";
const HIGGSFIELD_URL = "https://higgsfield.ai/zh/ai/video";
const HIGGSFIELD_SITE = /^https?:\/\/([a-z0-9-]+\.)*higgsfield\.ai(\/|$)/i;
const CLERK_ORIGIN = "https://higgsfield.ai";
const CLERK_BASE = "https://higgsfield.ai/_clerk/v1";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
const PORTS = [19222, 19223];
const WEB_PORT = Number(process.env.HIGGSFIELD_WEB_PORT || 18666);
const gatewayPort = Number(process.env.HIGGSFIELD_GATEWAY_PORT || (WEB_PORT === 18666 ? 18667 : 0));
const localKeys = localKeyManager(DATA_DIR, WEB_PORT, gatewayPort);
const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");
const ACTIVE_REMOTE_STATUSES = new Set(["queued", "pending", "in_progress", "processing", "running", "created"]);

const MODELS = {
  kling_4_5_preview: {
    label: "Kling-4.5-preview",
    fnfPath: "kling_4_5_preview",
    resolutions: ["480P"],
    minDuration: 3,
    maxDuration: 45,
    free: { resolutions: ["480P"], maxDuration: 45 },
  },
  muse_video_2_0: {
    label: "Muse2.0",
    fnfPath: "muse_video_2_0",
    resolutions: ["720P"],
    minDuration: 4,
    maxDuration: 20,
    free: { resolutions: ["720P"], maxDuration: 20 },
  },
  seedance_2_6: {
    label: "Seedance-2.6",
    fnfPath: "seedance_2_6",
    resolutions: ["720P"],
    minDuration: 4,
    maxDuration: 30,
    free: { resolutions: ["720P"], maxDuration: 30 },
  },
  seedance_2_6_flash: {
    label: "Seedance-2.6-Flash",
    fnfPath: "seedance_2_6_flash",
    resolutions: ["720P"],
    minDuration: 4,
    maxDuration: 30,
    free: { resolutions: ["720P"], maxDuration: 30 },
  },
  cameo: {
    label: "Cameo (Isekai)",
    fnfPath: "cameo",
    resolutions: ["1080P"],
    minDuration: 4,
    maxDuration: 30,
    free: { resolutions: ["1080P"], maxDuration: 30 },
  },
  happy_wan: {
    label: "HappyWan",
    fnfPath: "happy_wan",
    resolutions: ["480P", "720P", "1080P"],
    minDuration: 2,
    maxDuration: 45,
    free: { resolutions: ["480P", "720P", "1080P"], maxDuration: 45 },
  },
  magi_2_5: MAGI_MODEL,
  ...EXTRA_MODELS,
};
const MODEL_ORDER = ["kling_4_5_preview","muse_video_2_0","seedance_2_6","cameo",
  "animation_studio_video","hf_mult_motion_control","muse_image_2_0",
  "seedance_2_6_flash","happy_wan","magi_2_5"];
const CAMEO_MAX_IMAGES = 10;
const VIDEO_URL_IGNORE_KEYS = new Set([
  "input", "params", "medias", "request", "reference_elements",
  "prompt", "source_medias", "input_medias",
]);
const RES_SIZE = {
  "480p": { "9:16": [480, 854], "16:9": [854, 480], "1:1": [480, 480], "4:3": [640, 480], "3:4": [480, 640], "21:9": [1120, 480] },
  "720p": { "9:16": [720, 1280], "16:9": [1280, 720], "1:1": [720, 720], "4:3": [960, 720], "3:4": [720, 960], "21:9": [1680, 720] },
  "1080p": { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080], "4:3": [1440, 1080], "3:4": [1080, 1440], "21:9": [2520, 1080] },
  "4k": { "9:16": [2160, 3840], "16:9": [3840, 2160], "1:1": [2160, 2160], "4:3": [2880, 2160], "3:4": [2160, 2880], "21:9": [4032, 1728] },
};
const SEEDANCE_2_6_RES_SIZE = {
  "720p": { "21:9": [1344, 576] },
  "1080p": { "21:9": [2016, 864] },
  "4k": { "21:9": [4032, 1728] },
};

const state = {
  assets: { image: [], audio: [], video: [] },
  tasks: [],
  logs: [],
  accounts: [],
  runningTasks: new Set(),
  submitQueue: [],
  retryPolicy: {...defaults},
  dispatchingTasks: false,
  activeTurnstile: null,
};
let turnstileChain = Promise.resolve();
let activeTurnstileChild = null;
const proxyQueues = Object.fromEntries(PORTS.map((port) => [port, { chain: Promise.resolve(), pending: 0 }]));
const backgroundedPorts = new Set();

await mkdir(DATA_DIR, { recursive: true });
await mkdir(UPLOAD_DIR, { recursive: true });
await mkdir(DOWNLOAD_DIR, { recursive: true });
let saveQueue = Promise.resolve();
await loadState();
await loadAccounts();
const official = await officialAccounts(DATA_DIR);
const firefox = await firefoxAccounts(DATA_DIR);
const webSync = createWebSync(official.saveWebQuota);
const browserImport = createBrowserImport(importCapturedBrowserAccount);
const creditJobs = officialTasks(assetById);

function taskAccount(task) {
  if (task.execution === "firefox") return firefox.find(task.accountId);
  if (task.execution === "credits" || task.execution === "web") return officialAccount(task.accountId);
  return state.accounts.find((item) => item.id === task.accountId);
}

function officialAccount(id) {
  return official.publicRecords().find((a) => a.id === id);
}

function accountList() {
  const authorized = official.publicRecords();
  return [...firefox.list(authorized), ...authorized.map((account) => ({
    ...account, ...webSync.status(account.id), activeModels: activeAccountModels(account.id),
    busy: isAccountBusy(account.id),
  })), ...state.accounts.map(publicAccount)];
}

function log(text) {
  const line = `${new Date().toLocaleTimeString("zh-CN", { hour12: false })} ${text}`;
  state.logs.push(line);
  if (state.logs.length > 500) state.logs.splice(0, state.logs.length - 500);
  console.log(line);
}

function friendlyError(error) {
  const text = String(error?.message || error || "");
  if (/HTTP 423/i.test(text) && /account_blocked/i.test(text)) {
    return "账号被 Higgsfield 限制（HTTP 423 account_blocked），请在官网核查账号状态";
  }
  if (text.includes("HTTP 429") || text.includes("concurrent_jobs_limit") || text.includes("rate_limit_reached")) {
    return "平台当前限制并发或请求频率，请稍后再试";
  }
  if (text.includes("free_generation_not_allowed")) return "该模型没有可用免费额度";
  if (text.includes("not_enough_credits")) return "账号积分不足且没有该模型的免费额度";
  if (text.includes("job_minimum_pro_plan_required")) return "当前套餐不支持该清晰度，需要 Pro 或 Ultimate 套餐";
  if (text.includes("Cookie 登录失效") || text.includes("banned") || text.includes("User banned")) return "Cookie 登录失效或账号已被封禁";
  if (text.includes("Job not found")) {
    return "任务 ID 查不到，通常是旧任务残留或提交返回的不是生成任务";
  }
  if (text.includes("ECONNREFUSED")) {
    return "请求代理浏览器未连接，请稍后重试";
  }
  if (/Failed to fetch|页面请求失败|FETCH_ERROR/i.test(text)) {
    return "浏览器代理页面未就绪或网络异常，请稍后重试";
  }
  if (/Execution context|context was destroyed|Cannot find context|Inspected target navigated/i.test(text)) {
    return "请求代理页面正在跳转/刷新，请稍后重试";
  }
  if (text.includes("turnstile_cancelled") || text.includes("已取消人机验证") || text.includes("验证小窗已关闭")) {
    return "已取消人机验证，可点击「提交」重新弹出验证小窗";
  }
  if (text.includes("turnstile_timeout") || text.includes("等待人机验证超时")) {
    return "人机验证超时，可点击「提交」重新弹出验证小窗";
  }
  if (text.includes("turnstile_required") || text.includes("turnstile_failed")) {
    return "需要完成 Cloudflare 人机验证（请在弹出的小窗中点击验证框）";
  }
  if (text.includes("DataDome") || text.includes("Just a moment") || text.includes("captcha")) {
    return "触发 DataDome 人机验证，请稍后重试或更换网络";
  }
  if (text.includes("IP check not finished")) {
    return "素材还在 IP 检查中，请稍后重试";
  }
  return text.length > 180 ? `${text.slice(0, 180)}...` : text;
}

async function resolveStoredPath(storedPath, fallbackDir) {
  if (!storedPath) return storedPath;
  try {
    await stat(storedPath);
    return storedPath;
  } catch {}
  const candidate = path.join(fallbackDir, path.basename(String(storedPath)));
  if (candidate !== storedPath) {
    try {
      await stat(candidate);
      return candidate;
    } catch {}
  }
  return storedPath;
}

function pipeFile(res, filePath, options) {
  const stream = createReadStream(filePath, options);
  stream.on("error", (error) => {
    log(`读取文件失败（${path.basename(filePath)}）：${error?.message || error}`);
    if (!res.headersSent) {
      notFound(res);
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
  stream.pipe(res);
  return stream;
}

async function loadState() {
  try {
    const text = await readFile(path.join(DATA_DIR, "state.json"), "utf8");
    const saved = JSON.parse(text);
    state.assets = saved.assets || state.assets;
    state.tasks = saved.tasks || [];
    // The old default of three controlled only busy retries. The new policy
    // makes every definite retry share a nine-attempt budget.
    const policy=saved.retryPolicy;
    state.retryPolicy = parsePolicy(policy?.maxRetries===10 || policy?.maxRetries===3
      ? {...policy,maxRetries:9} : policy) || {...defaults};
    let migrated = false;
    for (const kind of ["image", "audio", "video"]) {
      for (const asset of state.assets[kind] || []) {
        if (!asset?.path) continue;
        const resolved = await resolveStoredPath(asset.path, UPLOAD_DIR);
        if (resolved !== asset.path) {
          asset.path = resolved;
          migrated = true;
        }
      }
    }
    for (const task of state.tasks) {
      if (!task?.localOutput) continue;
      const resolved = await resolveStoredPath(task.localOutput, DOWNLOAD_DIR);
      if (resolved !== task.localOutput) {
        task.localOutput = resolved;
        migrated = true;
      }
    }
    if (migrated) await saveState();
  } catch {}
}

function saveState() {
  // Parallel media uploads and task creation must not interleave writes to state.json.
  const pending = saveQueue.then(() => writeFile(path.join(DATA_DIR, "state.json"),
    JSON.stringify({ assets: state.assets, tasks: state.tasks, retryPolicy:state.retryPolicy }, null, 2), "utf8"));
  saveQueue = pending.catch(() => {});
  return pending;
}

async function loadAccounts() {
  try {
    const text = await readFile(ACCOUNTS_FILE, "utf8");
    const saved = JSON.parse(text);
    state.accounts = Array.isArray(saved.accounts) ? saved.accounts : [];
  } catch {
    state.accounts = [];
  }
}

let accountWrites = Promise.resolve();
async function saveAccounts() {
  try {
    const next = accountWrites.then(() => writeFile(ACCOUNTS_FILE,
      JSON.stringify({ accounts: state.accounts, savedAt: new Date().toISOString() }, null, 2), "utf8"));
    accountWrites = next.catch(() => {});
    await next;
  } catch (error) {
    log(`保存账号池失败：${error.message || error}`);
  }
}

function decodeJwtPayload(token) {
  try {
    const part = String(token || "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(part, "base64").toString("utf8"));
  } catch {
    return {};
  }
}

function accountKey(account) {
  return String(account?.id || account?.email || account?.session_id || "").toLowerCase();
}

function activeAccountModels(id) {
  const models = new Set();
  for (const task of state.tasks) {
    if (!task.accountId || task.accountId !== id || task.deleted || taskDone(task) || taskFailed(task)) continue;
    if (state.runningTasks.has(task.id) || task.taskId) {
      models.add(String(task.model || "default"));
    }
  }
  return [...models];
}

function isAccountBusy(id) {
  return activeAccountModels(id).length > 0;
}

const accountChecks = new Map();

function publicAccountId(account) {
  // Older cookie-only imports sometimes use the session ID as their internal key.
  return account.id === account.session_id
    ? createHash("sha256").update(account.id).digest("hex")
    : account.id;
}

function publicAccount(account) {
  const activeModels = activeAccountModels(account.id);
  return {
    id: publicAccountId(account),
    email: account.email === account.session_id ? "" : account.email || "",
    name: account.name || "",
    source: "import",
    backupAvailable: true,
    backupExact: account.importSource?.format === "json",
    importFormat: account.importSource?.format || path.extname(account.name || "").slice(1).toLowerCase() || "",
    status: account.status || "unchecked",
    banReason: account.banReason || "",
    plan: account.plan || "",
    credits: account.credits ?? null,
    dailyCredits: account.dailyCredits ?? null,
    seconds: account.seconds ?? null,
    freeGensMap: account.freeGensMap || null,
    freeCheckedAt: account.freeCheckedAt || "",
    quotaError: account.quotaError || "",
    checking: accountChecks.has(account),
    lastChecked: account.lastChecked || 0,
    lastError: account.lastError || "",
    addedAt: account.addedAt || 0,
    busy: activeModels.length > 0,
    busyUntil: account.busyUntil > Date.now() ? account.busyUntil : 0,
    blockedModels: Object.keys(account.blockedModels || {}).filter(m=>Object.hasOwn(MODELS,m)),
    activeModels,
  };
}

function parseNetscapeCookies(text) {
  const out = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
    else if (line.startsWith("#")) continue;
    const parts = line.split("\t");
    if (parts.length < 7) continue;
    const [domain, , cookiePath, , , name] = parts;
    const value = parts.slice(6).join("\t");
    if (name && name.trim()) {
      out.push({ name: name.trim(), value: value.trim(), domain: (domain || ".higgsfield.ai").trim(), path: (cookiePath || "/").trim() });
    }
  }
  return out;
}

function parseCookieImport(text, name = "") {
  const original = String(text || "");
  const raw = original.replace(/^\uFEFF/, "").trim();
  if (!raw) return null;
  let data = null;
  let jsonParsed = false;
  try {
    data = JSON.parse(raw);
    jsonParsed = true;
  } catch {}
  let list = [];
  let presetFree = null;
  let presetEmail = "";
  if (data && typeof data === "object" && !Array.isArray(data)) {
    if (Array.isArray(data.cookies)) list = data.cookies;
    if (data.free_gens && typeof data.free_gens === "object") presetFree = data.free_gens;
    else if (data.freeGens && typeof data.freeGens === "object") presetFree = data.freeGens;
    if (typeof data.email === "string" && data.email.trim()) presetEmail = data.email.trim().toLowerCase();
  } else if (Array.isArray(data)) {
    list = data;
  } else if (raw.includes("\t")) {
    list = parseNetscapeCookies(raw);
  }
  if (!list.length && !data) {
    const line = raw.replace(/^cookie:\s*/i, "");
    list = line.split(/;\s*/).map((pair) => {
      const index = pair.indexOf("=");
      if (index <= 0) return null;
      return { name: pair.slice(0, index).trim(), value: pair.slice(index + 1).trim() };
    }).filter(Boolean);
  }
  const cookies = [];
  for (const item of list) {
    if (!item || !item.name) continue;
    const domain = String(item.domain || ".higgsfield.ai").trim() || ".higgsfield.ai";
    cookies.push({
      name: String(item.name),
      value: String(item.value ?? ""),
      domain,
      path: String(item.path || "/"),
    });
  }
  if (!cookies.length) return null;
  const session = cookies.find((cookie) => cookie.name === "__session" || cookie.name.startsWith("__session"));
  if (!session) return null;
  const info = decodeJwtPayload(session.value);
  if (!info.sid) return null;
  const email = String(info.email || presetEmail || "").toLowerCase();
  const id = email || String(info.sid);
  const freeGensMap = presetFree ? quotaMap(presetFree) : null;
  return {
    id,
    email: email || id,
    name: name || "",
    cookies,
    session_jwt: session.value,
    session_id: String(info.sid),
    workspace_id: String(info.workspace_id || ""),
    importSource: rememberImport(original,name,jsonParsed),
    ...(freeGensMap ? { freeGensMap, freeCheckedAt: "导入预置", quotaError: "" } : {}),
    status: "unchecked",
    addedAt: Date.now(),
  };
}

async function importCapturedBrowserAccount(captured) {
  const parsed = parseCookieImport(captured?.text || "", captured?.name || "");
  if (!parsed) throw new Error("生成的 JSON 无法导入，请重新登录后重试。");
  const index = state.accounts.findIndex((account) => accountKey(account) === accountKey(parsed));
  let added = 0;
  let updated = 0;
  let saved;
  if (index >= 0) {
    saved = { ...state.accounts[index], ...parsed, addedAt: state.accounts[index].addedAt || parsed.addedAt, lastError: "" };
    state.accounts[index] = saved;
    updated = 1;
  } else {
    saved = parsed;
    state.accounts.push(saved);
    added = 1;
  }
  await saveAccounts();
  log(`浏览器登录自动导入：${saved.email || "Higgsfield 账号"}，${added ? "新增" : "更新"} 1 个`);
  refreshAccountInfo(saved).catch((error) => log(`${saved.email} 查询额度失败：${friendlyError(error)}`));
  return { email: saved.email, added, updated };
}

function accountCookieHeader(account) {
  return (account.cookies || []).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

function accountDatadome(account) {
  const found = (account.cookies || []).find((cookie) => cookie.name === "datadome");
  return found ? String(found.value || "") : "";
}

async function accountToken(account, force = false) {
  if (!force && account.jwt && Date.now() - Number(account.jwtAt || 0) < 45000) return account.jwt;
  const sid = account.session_id || decodeJwtPayload(account.session_jwt).sid;
  if (!sid) throw new Error("Cookie 里没有找到 Clerk 会话（__session）");
  const res = await fetch(
    `${CLERK_BASE}/client/sessions/${sid}/tokens?__clerk_api_version=2026-11-18&_clerk_js_version=6.46.3`,
    {
      method: "POST",
      headers: {
        Accept: "*/*",
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: CLERK_ORIGIN,
        Referer: `${CLERK_ORIGIN}/zh/ai/video`,
        "User-Agent": UA,
        Cookie: accountCookieHeader(account),
      },
      body: "organization_id=&tab_state=hidden&token=",
      signal: AbortSignal.timeout(30000),
    },
  );
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok || !data?.jwt) {
    const banned = banMarker(`HTTP ${res.status} ${text}`);
    if (res.status === 401 || res.status === 403 || banned || /\binvalid\b/i.test(text)) {
      account.status = "invalid";
      account.banReason = banned;
      account.lastError = banned ? "Higgsfield 明确返回账号被封禁" : "Cookie 登录失效";
      await saveAccounts();
    }
    throw new Error(`刷新 Token 失败 HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const info = decodeJwtPayload(data.jwt);
  account.jwt = data.jwt;
  account.jwtAt = Date.now();
  if (info.sid) account.session_id = String(info.sid);
  if (info.workspace_id) account.workspace_id = String(info.workspace_id);
  if (info.email) account.email = String(info.email).toLowerCase();
  return account.jwt;
}

function json(res, data, status = 200) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" });
  res.end(body);
}

function notFound(res) {
  json(res, { error: "not found" }, 404);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function parseJsonBody(req) {
  return readBody(req).then((buffer) => (buffer.length ? JSON.parse(buffer.toString("utf8")) : {}));
}

function extToKind(filename) {
  const ext = path.extname(filename).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(ext)) return "image";
  if ([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"].includes(ext)) return "audio";
  if ([".mp4", ".mov", ".avi", ".mkv", ".webm"].includes(ext)) return "video";
  return "file";
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
  }[ext] || "application/octet-stream";
}

function guessMime(filename, kind) {
  const ext = path.extname(filename).toLowerCase();
  if (kind === "audio") {
    return { ".wav": "audio/x-wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".ogg": "audio/ogg" }[ext] || "application/octet-stream";
  }
  return { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".bmp": "image/bmp" }[ext] || "application/octet-stream";
}

function sanitizeFilename(name) {
  return path.basename(String(name || "asset")).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_");
}

function parseMultipart(buffer, contentTypeHeader) {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentTypeHeader || "")?.[1] || /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentTypeHeader || "")?.[2];
  if (!boundary) throw new Error("missing multipart boundary");
  const marker = Buffer.from(`--${boundary}`);
  const parts = [];
  let offset = buffer.indexOf(marker);
  while (offset !== -1) {
    const next = buffer.indexOf(marker, offset + marker.length);
    if (next === -1) break;
    let part = buffer.subarray(offset + marker.length, next);
    if (part.subarray(0, 2).toString() === "\r\n") part = part.subarray(2);
    if (part.subarray(0, 2).toString() === "--") break;
    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd > 0) {
      const headers = part.subarray(0, headerEnd).toString("utf8");
      let data = part.subarray(headerEnd + 4);
      if (data.subarray(data.length - 2).toString() === "\r\n") data = data.subarray(0, data.length - 2);
      const name = /name="([^"]+)"/i.exec(headers)?.[1] || "";
      const filename = /filename="([^"]*)"/i.exec(headers)?.[1] || "";
      parts.push({ name, filename, data });
    }
    offset = next;
  }
  return parts;
}

function browserLabel(port) {
  return `浏览器${PORTS.indexOf(Number(port)) + 1}(${port})`;
}

function resolutionSize(ratio, resolution, model = "") {
  const resKey = String(resolution || "720p").toLowerCase();
  const ratioKey = String(ratio || "9:16");
  if (model === "seedance_2_6" || model === "seedance_2_6_flash") {
    const override = SEEDANCE_2_6_RES_SIZE[resKey]?.[ratioKey];
    if (override) return override;
  }
  const table = RES_SIZE[resKey] || RES_SIZE["720p"];
  return table[ratioKey] || table["9:16"];
}

function taskDone(task) {
  const status = String(task.status || "").toLowerCase();
  return Boolean(task.output) && (status.includes("完成") || status.includes("done") || status.includes("completed"));
}

function taskFailed(task) {
  const status = String(task.status || "").replace(/^\S+@\S+\s+/,"").toLowerCase();
  return ["失败", "failed", "error", "cancel", "取消"].some((word) => status.includes(word));
}

function taskQueued(task) {
  const status = String(task.status || "");
  return status.includes("任务排队") || status.includes("排队中") || status.includes("提交中") || status.includes("账号忙") || status.includes("等待重试") || status.includes("远端已有生成") || status.includes("等待空闲");
}

function taskActiveJob(task) {
  const status = String(task.status || "").toLowerCase();
  return Boolean(task.taskId) && !task.output && !task.deleted && !taskFailed(task) && (
    ["queued", "pending", "in_progress", "processing", "running", "created"].some((word) => status.includes(word)) ||
    status.includes("轮询") ||
    status.includes("生成")
  );
}

function activeSubmission(t) {
  return !t.deleted && (state.runningTasks.has(t.id) || (!!t.taskId && !taskDone(t) && !taskFailed(t)));
}
const parallelBatch = createBatch({
  state, refresh:refreshAccountInfo, save:saveState, run:runTask, log,
  allowed:t => Object.hasOwn(MODELS,t.model), canUseFree:useFreeFor,
  active:activeSubmission,
});

let wakeTimer, dispatchAgain=false;
function wakeQueue() {
  dispatchTaskQueue().catch(error=>log("调度失败："+friendlyError(error)));
}
function armWake() {
  clearTimeout(wakeTimer);
  const ms=nextWake(state.tasks,state.submitQueue,state.runningTasks,Date.now());
  if(ms!==null) {
    wakeTimer=setTimeout(wakeQueue,ms);
    wakeTimer.unref();
  }
}
function deferTask(task,reason) {
  task.status=task.autoSubmit ? "提交失败" : "待提交";
  task.error=reason;
  task.accountId="";
  task.accountEmail="";
  delete task.retryAt;
  delete task.queueReason;
  delete task.waitUntil;
}

function enqueueTask(task) {
  if (!task || task.deleted || taskDone(task) || task.taskId || task.output || task.retryAt>Date.now()) return false;
  if (state.runningTasks.has(task.id)) return false;
  if (!state.submitQueue.includes(task.id)) state.submitQueue.push(task.id);
  task.status = "任务排队";
  return true;
}

async function dispatchTaskQueue() {
  if (state.dispatchingTasks) {dispatchAgain=true;return;}
  state.dispatchingTasks = true;
  try {
    for (const task of state.tasks) {
      if (isWaitingRetry(task) && task.retryAt<=Date.now() && !state.submitQueue.includes(task.id)) enqueueTask(task);
    }
    // 扫描整条队列，避免队首某模型占满时阻塞后面的其它模型任务
    let progressed = true;
    while (progressed && state.submitQueue.length) {
      progressed = false;
      for (let i = 0; i < state.submitQueue.length; i++) {
        const taskId = state.submitQueue[i];
        const task = state.tasks.find((item) => item.id === taskId);
        if (!task || task.deleted || taskDone(task) || task.taskId || task.output || state.runningTasks.has(task.id)) {
          state.submitQueue.splice(i, 1);
          i -= 1;
          continue;
        }
        if (task.execution === "firefox" || task.execution === "web") {
          state.submitQueue.splice(i--, 1);
          continue;
        }
        const paid = task.execution === "credits";
        const choice = paid ? {account:taskAccount(task)} : selectAccount(state.accounts,task,{
          active:a=>state.tasks.some(t=>activeSubmission(t) && sameAccount(t,a)),
          checking:a=>accountChecks.has(a),canUseFree:useFreeFor,
        });
        const account = choice.account;
        if (paid && (!account || account.status === "invalid")) {
          task.status = "提交失败";
          task.error = "授权已变更，请重新选择任务账号。";
          creditJobs.forget(task.id);
          state.submitQueue.splice(i--, 1);
          continue;
        }
        if (paid && state.tasks.some(t=>activeSubmission(t) && sameAccount(t,account))) continue;
        if (!account) {
          if(choice.wait) {
            task.queueReason=choice.reason;
            task.waitUntil=choice.wakeAt;
          } else {
            state.submitQueue.splice(i--,1);
            const retrying=!!task.retryAt;
            deferTask(task,choice.reason);
            if(retrying) {task.status="重试失败";log(choice.reason);}
          }
          continue;
        }
        state.submitQueue.splice(i, 1);
        if(!paid) beginAttempt(task,account);
        state.runningTasks.add(task.id);
        task.accountId = account.id;
        task.accountEmail = account.email;
        task.status="提交中";
        await saveState();
        const execute = paid ? runCreditTask : runTask;
        execute(task, account).catch((error) => {
          log(`任务执行异常：${friendlyError(error)}`);
          state.runningTasks.delete(task.id);
        });
        progressed = true;
        break;
      }
    }
    await saveState();
  } finally {
    state.dispatchingTasks = false;
    armWake();
    if(dispatchAgain){dispatchAgain=false;queueMicrotask(wakeQueue);}
  }
}

function resumePollingTask(task, account) {
  if (state.runningTasks.has(task.id) || !account) return false;
  state.runningTasks.add(task.id);
  task.accountId = account.id;
  task.accountEmail = account.email;
  pollTask(task, account, task.taskId).catch(async (error) => {
    if (!task.deleted) {
      task.status = `${account.email} 轮询失败`;
      task.error = error.message || String(error);
      await saveState();
      log(`${account.email} 恢复轮询失败：${friendlyError(error)}`);
    }
  }).finally(() => {
    state.runningTasks.delete(task.id);
    if (task.execution!=="credits" && !task.deleted) refreshAccountInfo(account).catch(()=>{});
    dispatchTaskQueue().catch((error) => log(`队列调度失败：${friendlyError(error)}`));
  });
  return true;
}

async function restoreQueuedTasks() {
  let resumed = 0;
  let restored = 0;
  for (const task of state.tasks) {
    if (task.deleted || taskDone(task) || taskFailed(task)) continue;
    if (task.execution === "firefox") continue;
    if (taskActiveJob(task) && !task.output) {
      const account = taskAccount(task);
      if (resumePollingTask(task, account)) resumed += 1;
      continue;
    }
    if(isWaitingRetry(task)) {
      if(task.retryAt<=Date.now() && enqueueTask(task)) restored++;
      continue;
    }
    if(!task.taskId && /提交中|等待重试|账号忙/.test(task.status||"")) {
      task.status="需核对";
      task.error="旧任务缺少可恢复的重试记录，请核对官网后再决定是否提交。";
      await saveState();
      continue;
    }
    if (task.freeOnly && !task.taskId && (taskQueued(task) || task.status === "核对免费次数")) {
      if (task.status === "核对免费次数") holdFree(task,"上次核对已中断，未提交。");
      else {
        task.status = "需核对";
        task.error = "上次提交中断，请先核对平台记录，避免重复生成。";
      }
      await saveState();
      continue;
    }
    if (taskQueued(task) && !task.taskId && !task.output && task.model) {
      if (task.execution === "credits" || task.execution === "web") {
        task.status = "需核对";
        task.error = "服务曾重启，请先核对官网记录再决定是否重新提交。";
        await saveState();
        continue;
      }
      if (enqueueTask(task)) restored += 1;
    }
  }
  if (restored) {
    await saveState();
    log(`已恢复 ${restored} 个任务排队，继续按顺序调度`);
  }
  if (resumed) {
    await saveState();
    log(`已恢复 ${resumed} 个生成中任务，只继续轮询不重新提交`);
  }
  if (restored) {
    dispatchTaskQueue().catch((error) => log(`队列调度失败：${friendlyError(error)}`));
  }
  armWake();
}

function cdpAvailable(port) {
  return fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1000) }).then(() => true).catch(() => false);
}

async function cdpTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) });
  return response.json();
}

function hasHiggsfieldPage(targets) {
  return targets.some(
    (target) =>
      target.type === "page" &&
      HIGGSFIELD_SITE.test(String(target.url || "")) &&
      !/captcha|hf_turnstile_popup/i.test(String(target.url || "")),
  );
}

async function waitForHiggsfieldPage(port, timeoutMs = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (hasHiggsfieldPage(await cdpTargets(port))) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function ensureHiggsfieldPage(port) {
  // Request-only windows stay minimized. Explicit UI actions call openBrowser(port, true).
  await openBrowser(port, false);
  if (await waitForHiggsfieldPage(port, 3000)) return true;

  const newTabUrl = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(HIGGSFIELD_URL)}`;
  try {
    await fetch(newTabUrl, { method: "PUT", signal: AbortSignal.timeout(2000) });
  } catch {
    try {
      await fetch(newTabUrl, { signal: AbortSignal.timeout(2000) });
    } catch {}
  }

  if (await waitForHiggsfieldPage(port, 8000)) return true;
  await openBrowser(port);
  return waitForHiggsfieldPage(port, 12000);
}

function nodeScriptSpawnOptions(options = {}) {
  const env = { ...process.env, ...(options.env || {}) };
  if (process.versions.electron && !process.env.HIGGSFIELD_NODE_EXE) {
    env.ELECTRON_RUN_AS_NODE = "1";
  }
  return { ...options, env };
}

function nodeScriptRunner() {
  return process.env.HIGGSFIELD_NODE_EXE || process.execPath;
}

function runBrowserApi(method, url, payload, port, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const child = spawn(nodeScriptRunner(), [BROWSER_API, method.toUpperCase(), url, String(port)], nodeScriptSpawnOptions({ cwd: PROCESS_CWD, windowsHide: true }));
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("浏览器接口超时"));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error((err || out || "浏览器接口失败").slice(-900)));
      try {
        const result = JSON.parse(out || "{}");
        if (!result.ok) return reject(new Error(`HTTP ${result.status}: ${(result.text || "").slice(0, 700)}`));
        resolve(result.json ?? { raw: result.text || "" });
      } catch (error) {
        reject(new Error(`浏览器接口返回无法解析：${out.slice(-700)}`));
      }
    });
    child.stdin.end(payload == null ? "null" : JSON.stringify(payload));
  });
}

function pickProxyPort(preferredPort = null) {
  if (preferredPort && proxyQueues[Number(preferredPort)]) return Number(preferredPort);
  return [...PORTS].sort((a, b) => proxyQueues[a].pending - proxyQueues[b].pending || a - b)[0];
}

async function withProxyPort(taskFn, preferredPort = null) {
  const port = pickProxyPort(preferredPort);
  const queue = proxyQueues[port];
  queue.pending += 1;
  const previous = queue.chain;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  queue.chain = previous.then(() => gate);
  try {
    await previous.catch(() => {});
    if (!(await ensureHiggsfieldPage(port))) throw Object.assign(
      new Error(`${browserLabel(port)} 未找到 Higgsfield 页面，无法发起请求`),{code:"HF_NOT_SENT"});
    return await taskFn(port);
  } finally {
    queue.pending -= 1;
    release();
  }
}

function isTurnstileError(error) {
  const text = String(error?.message || error || "");
  return /turnstile_required|turnstile_failed/i.test(text);
}

function focusWindowByTitle(titleHint) {
  if (process.platform === "darwin") {
    const osa = 'try\ntell application "Google Chrome" to activate\nend try\ntry\ntell application "Microsoft Edge" to activate\nend try';
    spawn("osascript", ["-e", osa], { cwd: PROCESS_CWD, detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (process.platform !== "win32") return;
  const script = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class WinFocusTop {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  public static IntPtr FindByTitle(string needle) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(hWnd, sb, sb.Capacity);
      if (sb.ToString().IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) {
        found = hWnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$hwnd = [WinFocusTop]::FindByTitle(${JSON.stringify(titleHint)})
if ($hwnd -ne [IntPtr]::Zero) {
  [WinFocusTop]::ShowWindowAsync($hwnd, 9) | Out-Null
  [WinFocusTop]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
  [WinFocusTop]::SetForegroundWindow($hwnd) | Out-Null
}
`;
  spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script], {
    cwd: PROCESS_CWD,
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  }).unref();
}

async function focusTurnstilePopup() {
  const active = state.activeTurnstile;
  if (!active) return false;
  try {
    const targets = await cdpTargets(active.port);
    const popup = targets.find((item) => item.type === "page" && /hf_turnstile_popup/i.test(String(item.url || "")));
    if (popup?.id) {
      await fetch(`http://127.0.0.1:${active.port}/json/activate/${popup.id}`, { signal: AbortSignal.timeout(2000) }).catch(() => {});
    }
  } catch {}
  focusWindowByTitle(TURNSTILE_POPUP_TITLE);
  return true;
}

function cancelTurnstilePopup() {
  if (activeTurnstileChild) {
    try {
      activeTurnstileChild.kill("SIGTERM");
    } catch {}
    return true;
  }
  return false;
}

async function pickTurnstilePort() {
  for (const port of PORTS) {
    if (await cdpAvailable(port)) return port;
  }
  return PORTS[0];
}

function runTurnstilePopup(port, payload, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn(nodeScriptRunner(), [TURNSTILE_POPUP, String(port)], nodeScriptSpawnOptions({ cwd: PROCESS_CWD, windowsHide: true }));
    activeTurnstileChild = child;
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {}
      reject(new Error("turnstile_timeout: 等待人机验证超时"));
    }, timeoutMs + 5000);
    child.stdout.on("data", (data) => (out += data.toString()));
    child.stderr.on("data", (data) => (err += data.toString()));
    child.on("error", (error) => {
      clearTimeout(timer);
      if (activeTurnstileChild === child) activeTurnstileChild = null;
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (activeTurnstileChild === child) activeTurnstileChild = null;
      if (code !== 0) {
        if (code === 130 || code === null) return reject(new Error("turnstile_cancelled: 已取消人机验证"));
        return reject(new Error((err || out || "弹出人机验证小窗失败").slice(-600)));
      }
      let result;
      try {
        result = JSON.parse(out.trim().split(/\r?\n/).pop() || "{}");
      } catch {
        return reject(new Error(`人机验证返回无法解析：${out.slice(-400)}`));
      }
      if (result.ok && result.token) return resolve(String(result.token));
      if (result.cancelled) return reject(new Error(`turnstile_cancelled: ${result.error || "已取消人机验证"}`));
      if (result.timeout) return reject(new Error(`turnstile_timeout: ${result.error || "等待人机验证超时"}`));
      reject(new Error(result.error || "人机验证未完成"));
    });
    child.stdin.end(JSON.stringify({ ...payload, timeoutMs }));
  });
}

function requestTurnstileToken({ task, account, spec }) {
  const previous = turnstileChain;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  turnstileChain = previous.then(() => gate);

  return (async () => {
    await previous.catch(() => {});
    const port = await pickTurnstilePort();
    if (!(await ensureHiggsfieldPage(port))) {
      throw new Error(`${browserLabel(port)} 未找到 Higgsfield 页面，无法弹出人机验证小窗`);
    }
    state.activeTurnstile = {
      id: randomUUID(),
      taskId: task.id,
      modelLabel: spec.label,
      accountEmail: account.email,
      port,
      startedAt: Date.now(),
    };
    task.status = `${account.email} 等待人机验证`;
    task.error = "已弹出验证小窗，请点击验证框完成确认";
    await saveState();
    log(`${account.email} ${spec.label} 需要人机验证，已弹出小窗等待点击`);
    try {
      const token = await runTurnstilePopup(port, {
        title: TURNSTILE_POPUP_TITLE,
        subtitle: `${spec.label} · ${account.email} — 请点击下方验证框，通过后自动继续提交`,
        sitekey: TURNSTILE_SITEKEY,
        action: TURNSTILE_ACTION,
      });
      log(`${account.email} 人机验证通过，继续提交 ${spec.label}`);
      return { token, port };
    } finally {
      state.activeTurnstile = null;
      backgroundedPorts.delete(port);
      release();
    }
  })();
}

function runAccountApi(port, request, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(nodeScriptRunner(), [ACCOUNT_API, String(port)], nodeScriptSpawnOptions({ cwd: PROCESS_CWD, windowsHide: true }));
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("浏览器代理请求超时"));
    }, timeoutMs);
    child.stdout.on("data", (data) => (out += data.toString()));
    child.stderr.on("data", (data) => (err += data.toString()));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error((err || out || "账号接口失败").slice(-800)));
      let result;
      try {
        result = JSON.parse(out || "{}");
      } catch {
        return reject(new Error(`账号接口返回无法解析：${out.slice(-500)}`));
      }
      if (!result || result.status === 0) return reject(new Error(result?.text || "页面请求失败"));
      if (!result.ok) {
        const text = String(result.text || "");
        if (/captcha|Just a moment|datadome/i.test(text)) return reject(new Error("触发 DataDome 人机验证"));
        const detail = result.json?.detail;
        const body = detail != null ? JSON.stringify(detail) : text;
        return reject(new Error(`HTTP ${result.status}: ${body.slice(0, 500)}`));
      }
      resolve(result.json ?? { raw: result.text || "" });
    });
    child.stdin.end(JSON.stringify(request));
  });
}

async function callAccountApi(account, method, apiUrl, payload = null, options = {}) {
  if (!account) throw new Error("没有可用账号");
  const token = await accountToken(account, Boolean(options.forceToken));
  const request = {
    method: String(method || "GET").toUpperCase(),
    url: String(apiUrl),
    payload: payload === undefined ? null : payload,
    token,
    realm: account.workspace_id || "",
    datadome: accountDatadome(account),
    turnstileToken: String(options.turnstileToken || ""),
  };
  return withProxyPort((port) => runAccountApi(port, request, options.timeoutMs || 120000), options.port || null);
}

async function accountApi(account, method, pathName, payload = null, options = {}) {
  const apiUrl = /^https?:\/\//i.test(pathName) ? pathName : `${HIGGSFIELD_API_BASE}${pathName}`;
  try {
    return await callAccountApi(account, method, apiUrl, payload, options);
  } catch (error) {
    const message = String(error?.message || error);
    if (method==="GET" && /Failed to fetch|页面请求失败|Execution context|context was destroyed|Cannot find context|Target closed|Session closed|Inspected target navigated/i.test(message) && Number(options.fetchRetries || 0) < 3) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return accountApi(account, method, pathName, payload, { ...options, fetchRetries: Number(options.fetchRetries || 0) + 1 });
    }
    if (/HTTP 401/.test(message) && !options.retried) {
      return callAccountApi(account, method, apiUrl, payload, { ...options, forceToken: true, retried: true });
    }
    throw error;
  }
}

function refreshAccountInfo(account) {
  if (!account) return Promise.resolve(null);
  if (!accountChecks.has(account)) {
    const check = queryAccountInfo(account).finally(() => {
      accountChecks.delete(account);
      if(state.submitQueue.length) wakeQueue();
    });
    accountChecks.set(account, check);
  }
  return accountChecks.get(account);
}

async function queryAccountInfo(account) {
  try {
    const user = await accountApi(account, "GET", "/user");
    const credits =
      Number(user.daily_credits || 0) +
      Number(user.subscription_credits || 0) +
      Number(user.package_credits || 0) +
      Number(user.bonus_credits || 0);
    account.credits = Math.round(credits * 100) / 100;
    account.dailyCredits = Number(user.daily_credits || 0);
    account.plan = String(user.plan_type || "");
    account.seconds = null;
    try {
      const data = await accountApi(account, "GET", "/user/generation-seconds");
      if (Array.isArray(data.items)) {
        account.seconds = data.items.reduce((sum, item) => sum + Math.max(0, Number(item.seconds_remaining || 0)), 0);
      }
    } catch {}
    try {
      const data = await accountApi(account, "GET", "/user/free-gens/v2");
      applyQuotaResponse(account, data);
    } catch {
      account.quotaError = "模型额度刷新失败";
    }
    account.status = "ok";
    account.banReason = "";
    account.lastError = "";
    account.lastChecked = Date.now();
  } catch (error) {
    const msg = friendlyError(error);
    const marker = banMarker(error);
    if (marker) {
      account.status = "invalid";
      account.banReason = marker;
    } else if (/Cookie 登录失效|HTTP 401|HTTP 403/i.test(String(error?.message || error))) {
      account.status = "invalid";
      account.banReason = "";
    }
    account.lastError = msg;
  }
  await saveAccounts();
  return account;
}

function focusBrowserWindow(port) {
  if (process.platform === "darwin") {
    const osa = 'try\ntell application "Google Chrome" to activate\nend try\ntry\ntell application "Microsoft Edge" to activate\nend try';
    spawn("osascript", ["-e", osa], { cwd: PROCESS_CWD, detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (process.platform !== "win32") return;
  const profile = path.join(ROOT, `higgsfield-debug-profile-${port}`);
  const profileLiteral = powershellLiteral(profile);
  const script = `
$profile = ${profileLiteral}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}

"@
$items = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*$profile*" }
foreach ($item in $items) {
  try {
    $p = Get-Process -Id $item.ProcessId -ErrorAction Stop
    if ($p.MainWindowHandle -ne 0) {
      [Win32]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null
      [Win32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
    }
  } catch {}
}
$shell = New-Object -ComObject WScript.Shell
$null = $shell.AppActivate("Higgsfield")
$null = $shell.AppActivate("Chrome")
`;
  spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script], {
    cwd: PROCESS_CWD,
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  }).unref();
}

function minimizeBrowserWindow(port) {
  if (process.platform !== "win32") return Promise.resolve(true);
  const profile = path.join(ROOT, `higgsfield-debug-profile-${port}`);
  const profileLiteral = powershellLiteral(profile);
  const script = `
$profile = ${profileLiteral}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32MinimizeHiggsfield {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
"@
$items = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*$profile*" -and $_.CommandLine -notlike "*--type=*" }
foreach ($item in $items) {
  try {
    $p = Get-Process -Id $item.ProcessId -ErrorAction Stop
    if ($p.MainWindowHandle -ne 0) {
      [Win32MinimizeHiggsfield]::ShowWindowAsync($p.MainWindowHandle, 6) | Out-Null
    }
  } catch {}
}
`;
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script], {
      cwd: PROCESS_CWD,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let errorText = "";
    child.stderr.on("data", (chunk) => { errorText += chunk.toString(); });
    child.once("error", () => {
      log(`${browserLabel(port)} 无法自动最小化，请手动最小化该窗口`);
      resolve(false);
    });
    child.once("close", (code) => {
      if (code !== 0) log(`${browserLabel(port)} 无法自动最小化，请手动最小化该窗口`);
      resolve(code === 0 && !errorText.trim());
    });
  });
}

async function activateHiggsfieldTab(port) {
  let target = null;
  try {
    const targets = await cdpTargets(port);
    target = targets.find((item) => item.type === "page" && HIGGSFIELD_SITE.test(String(item.url || "")) && !/hf_turnstile_popup/i.test(String(item.url || ""))) ||
      targets.find((item) => item.type === "page" && !/hf_turnstile_popup/i.test(String(item.url || "")));
  } catch {}
  if (!target || !HIGGSFIELD_SITE.test(String(target.url || ""))) {
    const newTabUrl = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(HIGGSFIELD_URL)}`;
    try {
      await fetch(newTabUrl, { method: "PUT", signal: AbortSignal.timeout(2000) });
    } catch {
      try {
        await fetch(newTabUrl, { signal: AbortSignal.timeout(2000) });
      } catch {}
    }
    try {
      const targets = await cdpTargets(port);
      target = targets.find((item) => item.type === "page" && HIGGSFIELD_SITE.test(String(item.url || ""))) || target;
    } catch {}
  }
  if (target?.id) {
    try {
      await fetch(`http://127.0.0.1:${port}/json/activate/${target.id}`, { signal: AbortSignal.timeout(2000) });
    } catch {}
  }
  focusBrowserWindow(port);
}

async function putMedia(item,mime,buffer,label) {
  const response=await fetch(item.upload_url,{method:"PUT",headers:{"Content-Type":item.content_type || mime},
    body:buffer,signal:AbortSignal.timeout(300000)});
  await response.body?.cancel().catch(()=>{});
  if(!response.ok) {
    const header=response.headers.get("retry-after");
    const seconds=header && (/^\d+$/.test(header) ? Number(header) : (Date.parse(header)-Date.now())/1000);
    const retryAfter=Number.isFinite(seconds) && seconds>0 ? Math.ceil(seconds) : undefined;
    throw Object.assign(new Error(`${label}上传失败 HTTP ${response.status}`),{status:response.status,retryAfter});
  }
}

async function uploadLocalMedia(asset, kind, account) {
  const cacheKey = account?.id || "default";
  asset.higgsfield ||= {};
  if (asset.higgsfield[cacheKey]) return asset.higgsfield[cacheKey];
  const filename = path.basename(asset.name || asset.path);
  const mime = guessMime(filename, kind);
  const resolvedPath = await resolveStoredPath(asset.path, UPLOAD_DIR);
  if (resolvedPath !== asset.path) {
    asset.path = resolvedPath;
    saveState().catch(() => {});
  }
  const fileBuffer = await readFile(resolvedPath);
  let media;
  if (kind === "audio") {
    const extension = path.extname(filename).slice(1).toLowerCase() || "wav";
    const created = await accountApi(account, "POST", "/audio", { extension, name: filename }, { timeoutMs: 300000 });
    if (!created.id || !created.upload_url) throw new Error(`音频上传初始化失败：${JSON.stringify(created).slice(0, 400)}`);
    await putMedia(created,mime,fileBuffer,"音频");
    const completed = await accountApi(account, "POST", `/audio/${created.id}/upload`, {}, { timeoutMs: 300000 });
    media = { ...completed, id: created.id, url: completed.url || created.url, type: "audio_input", name: filename, extension };
  } else if (kind === "video") {
    const extension = path.extname(filename).slice(1).toLowerCase() || "mp4";
    let item = null;
    let viaVideoApi = false;
    try {
      const created = await accountApi(account, "POST", "/media/batch", { mimetypes: [mime], source: "user_upload", surface: "seedance_2", force_ip_check: false }, { timeoutMs: 300000 });
      item = Array.isArray(created) ? created[0] : created;
    } catch (error) {
      if(!/HTTP (400|404|405|415|422)\b/.test(String(error?.message))) throw error;
      item = null;
    }
    if (!item?.id || !item?.upload_url) {
      viaVideoApi = true;
      const created = await accountApi(account, "POST", "/video", { extension, name: filename }, { timeoutMs: 300000 });
      item = created;
      if (!item?.id || !item?.upload_url) throw new Error(`视频上传初始化失败：${JSON.stringify(created).slice(0, 400)}`);
    }
    await putMedia(item,mime,fileBuffer,"视频");
    const completed = viaVideoApi
      ? await accountApi(account, "POST", `/video/${item.id}/upload`, {}, { timeoutMs: 300000 })
      : await accountApi(account, "POST", `/media/${item.id}/upload`, { filename, force_nsfw_check: true, force_ip_check: false, surface: "seedance_2" }, { timeoutMs: 300000 });
    media = {
      ...completed,
      id: item.id,
      url: completed.url || item.url,
      type: completed.type || (viaVideoApi ? "video_input" : "media_input"),
      name: filename,
      extension,
    };
  } else {
    const created = await accountApi(account, "POST", "/media/batch", { mimetypes: [mime], source: "user_upload", surface: "seedance_2", force_ip_check: false }, { timeoutMs: 300000 });
    const item = Array.isArray(created) ? created[0] : created;
    if (!item?.id || !item?.upload_url) throw new Error(`图片上传初始化失败：${JSON.stringify(created).slice(0, 400)}`);
    await putMedia(item,mime,fileBuffer,"图片");
    const completed = await accountApi(account, "POST", `/media/${item.id}/upload`, { filename, force_nsfw_check: true, force_ip_check: false, surface: "seedance_2" }, { timeoutMs: 300000 });
    media = { ...completed, id: item.id, url: completed.url || item.url, type: "media_input", name: filename, extension: path.extname(filename).slice(1).toLowerCase() };
  }
  asset.higgsfield[cacheKey] = media;
  await saveState();
  return media;
}

function useFreeFor(account, task) {
  const spec = MODELS[task.model];
  const quota = freeQuota(account, task.model);
  if (!spec || quota <= 0) return false;
  const resolution = String(task.resolution || "").toLowerCase();
  const freeResolutions = (spec.free?.resolutions || []).map((item) => item.toLowerCase());
  if (freeResolutions.length && !freeResolutions.includes(resolution)) return false;
  const duration = Number(task.duration || 0);
  if (spec.free?.maxDuration && duration > spec.free.maxDuration) return false;
  return true;
}

function formatKlingMedias(medias, klingMode = "frames") {
  const imgs = (medias || []).filter((m) => m && (m.role === "image" || m.role === "reference_image"));
  if (!imgs.length) return [];
  if (String(klingMode || "frames") === "reference" || imgs.length > 2) {
    return imgs.slice(0, 10).map((item) => ({ role: "reference_image", data: item.data }));
  }
  const out = [];
  if (imgs[0]) out.push({ role: "start_image", data: imgs[0].data });
  if (imgs[1]) out.push({ role: "end_image", data: imgs[1].data });
  return out;
}

function formatCameoMedias(medias) {
  const vids = (medias || []).filter((m) => m && m.role === "video");
  const imgs = (medias || []).filter((m) => m && m.role === "image");
  const compact = (role, item) => {
    const d = item?.data || {};
    if (d.id) {
      return { role, data: { id: String(d.id), type: String(d.type || (role === "video" ? "video_input" : "media_input")) } };
    }
    return { role, data: d };
  };
  const out = [];
  if (vids[0]) out.push(compact("video", vids[0]));
  for (const img of imgs.slice(0, CAMEO_MAX_IMAGES)) out.push(compact("image", img));
  return out;
}

function buildJobPayload(task, prompt, medias, account) {
  const spec = MODELS[task.model];
  if (!spec) throw new Error("不支持的模型：" + task.model);
  const ratio = String(task.ratio || "9:16");
  const resolution = String(task.resolution || spec.resolutions[0]).toLowerCase();
  const duration = spec.output === "image" ? 0 :
    Math.max(spec.minDuration, Math.min(spec.maxDuration, Number(task.duration || 5)));
  const [width, height] = spec.output === "image" ? [0,0] : resolutionSize(ratio, resolution, task.model);
  const useFree = useFreeFor(account, task);
  let payload, submitPath=spec.fnfPath;
  if (task.model === "seedance_2_6" || task.model === "seedance_2_6_flash") {
    payload = {
      params: {
        prompt,
        width,
        height,
        medias,
        resolution,
        generate_audio: true,
        bitrate_mode: "high",
        batch_size: 1,
        model: "default",
        duration,
        aspect_ratio: ratio,
      },
    };
    if (!useFree) payload.use_unlim = false;
  } else if (task.model === "kling_4_5_preview") {
    payload = {
      params: {
        prompt,
        duration,
        resolution,
        aspect_ratio: ratio,
        medias: formatKlingMedias(medias, task.klingMode),
        draft: resolution === "480p",
        batch_size: 1,
      },
    };
  } else if (task.model === "muse_video_2_0") {
    payload = {
      params: {
        prompt,
        mode: "generate",
        duration,
        aspect_ratio: ratio,
        width,
        height,
        batch_size: 1,
        medias,
      },
      use_unlim: false,
    };
  } else if (task.model === "cameo") {
    const cameoParams = { medias: formatCameoMedias(medias) };
    const cleanPrompt = String(prompt || "")
      .replace(/<<<(image|video)_(\d+)>>>/g, "@$1$2")
      .replace(/@(Image|Video)(\d+)/g, (_, k, n) => `@${k.toLowerCase()}${n}`)
      .trim();
    if (cleanPrompt) cameoParams.prompt = cleanPrompt;
    payload = { params: cameoParams };
  } else if (task.model === "happy_wan") {
    payload = {
      params: {
        prompt,
        duration,
        aspect_ratio: ratio,
        width,
        height,
        use_unlim: false,
        resolution,
        generate_audio: true,
        medias,
      },
      use_unlim: false,
    };
  } else if (task.model === "magi_2_5") {
    payload = buildMagiPayload(task, prompt, medias);
  } else if (Object.hasOwn(EXTRA_MODELS, task.model)) {
    ({path:submitPath,payload}=buildExtraPayload(task,prompt,medias));
  } else {
    throw new Error("不支持的模型：" + task.model);
  }
  if (useFree) payload.use_free_gens = true;
  return { path: submitPath, payload, useFree };
}

function extractSubmitJobId(data) {
  if (!data || typeof data !== "object") return "";
  for (const jobSet of data.job_sets || []) {
    for (const job of jobSet?.jobs || []) {
      if (job?.id) return String(job.id);
    }
  }
  if (data.id && (data.job_set_type || data.status || data.params)) return String(data.id);
  return findTaskId(data);
}

function markerPrompt(prompt, imageAssets, audioAssets, videoAssets = [], model = "") {
  let text = String(prompt || "").trim();
  if (model === "hf_mult_motion_control") return text;
  if (model === "cameo" && !text) return "";
  const missing = [];
  const replace = (asset, marker) => {
    const stem = path.parse(asset.name || "").name;
    for (const token of [`@${stem}`, `＠${stem}`, `@${asset.name}`, `＠${asset.name}`]) {
      if (!token) continue;
      text = text.replaceAll(token, marker);
    }
    if (model !== "cameo" && !text.includes(marker)) missing.push(`${marker} ${stem}`);
  };
  imageAssets.forEach((asset, index) => replace(asset, `<<<image_${index + 1}>>>`));
  audioAssets.forEach((asset, index) => replace(asset, `<<<audio_${index + 1}>>>`));
  videoAssets.forEach((asset, index) => replace(asset, `<<<video_${index + 1}>>>`));
  if (missing.length && text) text = `Assets:\n${missing.join("\n")}\n\n${text}`;
  return text;
}

function findTaskId(data) {
  if (!data || typeof data !== "object") return "";
  for (const key of ["task_id", "taskId", "job_id", "jobId", "generation_id", "generationId"]) {
    if (data[key]) return String(data[key]);
  }
  if (data.id && (data.job_set_type || data.status || data.results || data.result || data.params)) {
    return String(data.id);
  }
  for (const value of Object.values(data)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findTaskId(item);
        if (found) return found;
      }
    } else if (value && typeof value === "object") {
      const found = findTaskId(value);
      if (found) return found;
    }
  }
  return "";
}

function compactSubmitDebug(data) {
  if (!data || typeof data !== "object") return String(data || "");
  const keys = ["task_id", "taskId", "job_id", "jobId", "generation_id", "generationId", "id", "trace_id", "status", "detail", "message", "error"];
  const out = {};
  for (const key of keys) {
    if (data[key] != null) out[key] = data[key];
  }
  for (const key of ["job", "task", "generation", "data", "result"]) {
    if (data[key] && typeof data[key] === "object") out[key] = compactSubmitDebug(data[key]);
  }
  if (!Object.keys(out).length && Array.isArray(data.jobs)) {
    out.jobs = data.jobs.slice(0, 2).map((job) => compactSubmitDebug(job));
  }
  return JSON.stringify(out).slice(0, 700);
}

function normalizeJobs(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.jobs)) return data.jobs;
  if (Array.isArray(data?.items)) return data.items.flatMap((item) => item.recent_jobs || item.jobs || []);
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

async function accessibleJobs(port) {
  const types = ["seedance_unlimited", "seedance_2_unlimited", "seedance_2_0", "seedance"];
  const query = types.map((type) => `job_set_type=${encodeURIComponent(type)}`).join("&");
  const data = await runBrowserApi("GET", `${HIGGSFIELD_API_BASE}/jobs/accessible?${query}&size=100`, null, port, 120000);
  return normalizeJobs(data).filter((job) => job?.id);
}

async function activeRemoteJob(port) {
  const jobs = await accessibleJobs(port).catch(() => []);
  return jobs.find((job) => ACTIVE_REMOTE_STATUSES.has(String(job.status || "").toLowerCase())) || null;
}

async function canPollJob(taskId, port) {
  try {
    await runBrowserApi("GET", `${HIGGSFIELD_API_BASE}/jobs/${taskId}/status`, null, port, 120000);
    return true;
  } catch {
    return false;
  }
}

async function findSubmittedJobId(port, beforeIds, submit, submittedAt) {
  const candidates = [];
  const direct = findTaskId(submit);
  if (direct) candidates.push(direct);
  for (let attempt = 0; attempt < 8; attempt++) {
    const jobs = await accessibleJobs(port).catch(() => []);
    const fresh = jobs.find((job) => {
      if (beforeIds.has(String(job.id))) return false;
      if (!job.created_at) return true;
      return Number(job.created_at) >= submittedAt - 5;
    });
    if (fresh?.id) candidates.unshift(String(fresh.id));
    for (const id of [...new Set(candidates)]) {
      if (await canPollJob(id, port)) return id;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return "";
}

function isHiggsfieldBusyError(error) {
  const text = String(error?.message || error || "");
  return text.includes("HTTP 429") || text.includes("concurrent_jobs_limit") || text.includes("rate_limit_reached");
}

function findVideoUrl(data) {
  if (!data || typeof data !== "object") return "";
  for (const key of ["raw", "min", "video"]) {
    const url = data.results?.[key]?.url;
    if (typeof url === "string" && url.startsWith("http")) return url;
  }
  for (const [key, value] of Object.entries(data)) {
    if (VIDEO_URL_IGNORE_KEYS.has(String(key).toLowerCase())) continue;
    if (typeof value === "string" && /^https?:\/\/.+\.(mp4|mov|webm)(\?|$)/i.test(value)) return value;
    if (value && typeof value === "object") {
      const found = findVideoUrl(value);
      if (found) return found;
    }
  }
  return "";
}

function findImageUrl(data) {
  if (!data || typeof data !== "object") return "";
  for (const key of ["raw","image","min"]) {
    const url=data.results?.[key]?.url;
    if (typeof url === "string" && /^https?:\/\//i.test(url)) return url;
  }
  for (const [key,value] of Object.entries(data)) {
    if (VIDEO_URL_IGNORE_KEYS.has(key.toLowerCase())) continue;
    if (typeof value === "string" && /^https?:\/\/.+\.(png|jpe?g|webp)(\?|$)/i.test(value)) return value;
    if (value && typeof value === "object") {
      const found=findImageUrl(value);
      if (found) return found;
    }
  }
  return "";
}

function assetById(id) {
  for (const kind of ["image", "audio", "video"]) {
    const asset = state.assets[kind].find((item) => item.id === id);
    if (asset) return { kind, asset };
  }
  return null;
}

async function runTask(task, account) {
  if (!account) {
    task.status = "等待账号空闲";
    await saveState();
    return;
  }
  if (state.runningTasks.has(task.id) && !["提交中","并行提交中"].includes(task.status)) {
    log(`${account.email} 任务已在运行中，忽略重复提交`);
    return;
  }
  if (taskDone(task)) {
    log(`${account.email} 任务已完成，忽略重复提交`);
    return;
  }
  state.runningTasks.add(task.id);
  task.accountId = account.id;
  task.accountEmail = account.email;
  account.lastUsedAt = Date.now();
  await saveAccounts();
  let needsRefresh=true;
  let uploading="";
  try {
    if (task.deleted) return;
    const spec = MODELS[task.model];
    if (!spec) throw new Error("旧任务未绑定新模型，请删除后重新创建任务再提交");
    if (!state.accounts.includes(account) || account.busyUntil>Date.now() || !fitsFree(account,task,useFreeFor)) {
      deferTask(task,"账号或免费额度已变化，未提交。请刷新后重试。");
      await saveState();
      return;
    }
    task.status = `${account.email} 提交中`;
    task.error = "";
    await saveState();
    const images = (task.images || []).map((id) => assetById(id)?.asset).filter(Boolean);
    const audios = (task.audios || []).map((id) => assetById(id)?.asset).filter(Boolean);
    const videos = (task.videos || []).map((id) => assetById(id)?.asset).filter(Boolean);
    if (task.model === "cameo") {
      if (!images.length) throw new Error("Cameo (Isekai) 至少需要 1 张参考图");
      if (images.length > CAMEO_MAX_IMAGES) throw new Error(`Cameo 最多支持 ${CAMEO_MAX_IMAGES} 张参考图`);
      if (!videos.length && !String(task.prompt || "").trim()) {
        throw new Error("Cameo 需要 1 个参考视频(4~30s)，或填写提示词");
      }
    }
    if (task.model === "hf_mult_motion_control") {
      const max=task.genjutsuMode==="replace" ? 10 : 30;
      if (videos.length!==1 || images.length<1 || images.length>max)
        throw new Error(`Genjutsu 需要 1 个参考视频和 1–${max} 张参考图`);
      if (task.genjutsuMode==="replace" && !String(task.prompt || "").trim())
        throw new Error("物体替换需要填写提示词");
    }
    if (isImageTask(task) && (videos.length || audios.length || images.length>10))
      throw new Error("Muse Image 只支持 0–10 张参考图");
    const uploadImages = task.model === "cameo" ? images.slice(0, CAMEO_MAX_IMAGES) : images;
    const uploadVideos = task.model === "kling_4_5_preview" ? [] : (task.model === "cameo" ? videos.slice(0, 1) : videos);
    const uploadAudios = (task.model === "kling_4_5_preview" || task.model === "cameo") ? [] : audios;
    const medias = [];
    for(const [kind,label,items] of [["image","图片",uploadImages],["video","视频",uploadVideos],["audio","音频",uploadAudios]]) {
      for(const [index,asset] of items.entries()) {
        if(task.deleted) return;
        uploading=`${label} ${index+1}/${items.length}`;
        const cached=!!asset.higgsfield?.[account.id];
        medias.push({role:kind,data:await uploadLocalMedia(asset,kind,account)});
        uploading="";
        if(!cached) log(`${account.email} 已上传${label}素材：${asset.name}`);
      }
    }
    const prompt = markerPrompt(task.prompt, uploadImages, uploadAudios, uploadVideos, task.model);
    const built = buildJobPayload(task, prompt, medias, account);
    if (!built.useFree || !built.payload.use_free_gens || !fitsFree(account,task,useFreeFor) || !state.accounts.includes(account)) {
      deferTask(task,"免费额度已变化，本次未提交，未改用积分。");
      await saveState();
      return;
    }
    let submit;
    let turnstileToken = "";
    let submitPort = null;
    for (let turnstileAttempt = 0; turnstileAttempt < 3; turnstileAttempt++) {
      if (task.deleted) return;
      try {
        if (turnstileAttempt === 0) {
          log(`${account.email} 提交 ${spec.label}（${built.useFree ? "免费额度" : "积分"}）`);
        } else {
          task.status = `${account.email} 提交中`;
          task.error = "";
          await saveState();
        }
        submit = await accountApi(account, "POST", `/jobs/v2/${built.path}`, built.payload, {
          timeoutMs: 300000,
          turnstileToken,
          port: submitPort,
        });
        break;
      } catch (error) {
        const message = String(error?.message || error);
        if (task.deleted || task.taskId) return;
        const rejection=definiteRejection(error);
        if (quotaDenied(message)) {
          account.blockedModels={...account.blockedModels,[task.model]:true};
          const pending=scheduleTransient(task,account,state.retryPolicy,
            "该账号的模型免费额度被拒",Date.now(),0,{skipAccount:true});
          needsRefresh=false;
          log(pending ? `${spec.label} 额度被拒，改用其他有免费额度的账号重试。未改用积分。` :
            `${spec.label} 额度被拒，已停止自动重试。未改用积分。`);
          await Promise.all([saveAccounts(),saveState()]);
          return;
        }
        if (isHiggsfieldBusyError(error)) {
          const pending=scheduleBusy(task,account,state.retryPolicy,error);
          needsRefresh=false;
          log(pending ? `账号繁忙，${task.retryInterval} 秒后重试（${task.retryCount+1}/${task.retryLimit}）` : task.error);
          await Promise.all([saveAccounts(),saveState()]);
          return;
        }
        if (isTurnstileError(error) && turnstileAttempt < 2) {
          const verified = await requestTurnstileToken({ task, account, spec });
          turnstileToken = verified.token;
          submitPort = verified.port;
          continue;
        }
        if ([401,403].includes(rejection?.status)) {
          const pending=scheduleTransient(task,account,state.retryPolicy,
            "账号授权不可用",Date.now(),0,{skipAccount:true});
          needsRefresh=false;
          log(pending ? "账号授权不可用，等待切换其他账号。" : task.error);
          await saveState();
          return;
        }
        if (rejection) {
          if(rejection.blocked) {
            account.status="invalid";
            account.banReason="account_blocked";
            account.lastError=friendlyError(error);
          }
          const pending=scheduleTransient(task,account,state.retryPolicy,rejection.reason,
            Date.now(),0,{skipAccount:rejection.blocked});
          needsRefresh=false;
          log(pending ? `${rejection.reason}，${task.retryInterval} 秒后换号重试（${task.retryCount+1}/${task.retryLimit}）` :
            task.error);
          await Promise.all([saveAccounts(),saveState()]);
          return;
        }
        throw error;
      }
    }
    const jobId = extractSubmitJobId(submit);
    if (!jobId) throw new Error(`提交后没有返回任务 ID：${compactSubmitDebug(submit)}`);
    task.taskId = jobId;
    task.status = `${account.email} 轮询 ${jobId}`;
    await saveState();
    log(`${account.email} 已提交，task_id=${jobId}`);
    await pollTask(task, account, jobId);
  } catch (error) {
    if (!task.deleted) {
      const cause=uploading && transientUploadReason(error);
      const rejection=uploading && definiteRejection(error);
      const reason=error?.code==="HF_NOT_SENT" ? "请求窗口尚未就绪，尚未发送" :
        cause ? `${uploading} 上传异常（${cause}）` :
        rejection ? `${uploading} 上传被拒（HTTP ${rejection.status}）` : "";
      if(!task.taskId && !task.output && (reason || (uploading && isHiggsfieldBusyError(error)))) {
        if(rejection?.blocked) {
          account.status="invalid";
          account.banReason="account_blocked";
          account.lastError=friendlyError(error);
        }
        needsRefresh=false;
        const pending=reason ? scheduleTransient(task,account,state.retryPolicy,reason,Date.now(),error?.retryAfter,
          {skipAccount:!!rejection?.blocked}) :
          scheduleBusy(task,account,state.retryPolicy,error);
        const group=reason ? `重试账号 ${task.retryGroup-1}/3，本账号 ${task.retryWithin}/3，` : "";
        log(pending ? `${task.error}，${group}${task.retryInterval} 秒后重试（${task.retryCount+1}/${task.retryLimit}）` : task.error);
        if(!reason || rejection?.blocked) await saveAccounts();
        await saveState();
        return;
      }
      task.status = `${account.email} 失败`;
      task.error = friendlyError(error);
      log(`${account.email} 任务失败：${friendlyError(error)}`);
      await saveState();
    }
  } finally {
    state.runningTasks.delete(task.id);
    if (needsRefresh && state.accounts.includes(account)) refreshAccountInfo(account).catch(() => {});
    dispatchTaskQueue().catch((error) => log(`队列调度失败：${friendlyError(error)}`));
  }
}

async function runCreditTask(task, account) {
  try {
    task.status = "提交中";
    await saveState();
    task.taskId = await creditJobs.submit(task);
    task.status = "轮询中";
    await saveState();
    await pollTask(task, account, task.taskId);
  } catch (error) {
    if (!task.deleted) {
      task.status = task.taskId ? "轮询失败" : "提交失败";
      task.error = friendlyError(error);
      await saveState();
    }
  } finally {
    state.runningTasks.delete(task.id);
    official.refresh(account.id).catch(() => {});
    dispatchTaskQueue().catch((error) => log(friendlyError(error)));
  }
}

const checkingFailures=new Set();
function readJob(task,account,taskId) {
  return task.execution==="credits" ? creditJobs.get(account.id, taskId) :
    accountApi(account,"GET",`/jobs/${encodeURIComponent(taskId)}`,null,{timeoutMs:120000});
}

async function recordFailure(task,account,failure) {
  if(task.deleted || task.output) return;
  task.failure=failure;
  const eligible=retryableGenerationFailure(failure);
  const pending=eligible && scheduleConfirmedFailure(task,account,state.retryPolicy,failure.message);
  if(pending) {
    delete task.failure;
    log(`${task.modelLabel||"任务"} 已确认生成失败，等待其他账号重试（${task.retryCount+1}/${task.retryLimit}）：${failure.message}`);
  } else {
    task.status=eligible && task.retryLimit ? "重试失败" : "生成失败";
    task.error=eligible && task.retryLimit ? task.error : failure.message;
    log(`${task.modelLabel||"任务"} 生成失败 [${failure.provider_code||failure.provider_status}]：${failure.message}`);
  }
  await saveState();
}

async function pollTask(task, account, taskId) {
  let errors = 0;
  const startedAt = Date.now();
  let lastProgressLog = startedAt;
  log(`${account.email} 开始轮询 task_id=${taskId}`);
  for (let i = 0; i < 720; i++) {
    if (task.deleted) return;
    await new Promise((resolve) => setTimeout(resolve, 10000));
    const now = Date.now();
    if (now - lastProgressLog >= 30000) {
      lastProgressLog = now;
      log(`${account.email} 生成等待 ${Math.floor((now - startedAt) / 1000)} 秒`);
    }
    let data;
    try {
      data = await readJob(task,account,taskId);
      errors = 0;
    } catch (error) {
      errors += 1;
      task.status = `${account.email} 轮询重试 ${errors}/30`;
      task.error = friendlyError(error);
      await saveState();
      log(`${account.email} 轮询失败，准备重试 ${errors}/30：${friendlyError(error)}`);
      if (errors >= 30) throw error;
      continue;
    }
    const status = String(data.status || "unknown").toLowerCase();
    const failure=generationFailure(data);
    if(failure) return recordFailure(task,account,failure);
    delete task.failure;
    task.error="";
    const nextStatus = `${account.email} ${status}`;
    if (task.status !== nextStatus) {
      task.status = nextStatus;
      await saveState();
    }
    if (["queued", "pending", "in_progress", "processing", "running", "created"].includes(status)) continue;
    if (["completed", "complete", "succeeded", "success"].includes(status)) {
      const detail = task.execution === "credits" || data.results || data.result ? data : await accountApi(account, "GET", `/jobs/${taskId}`, null, { timeoutMs: 120000 });
      let url = isImageTask(task) ? findImageUrl(detail) : findVideoUrl(detail);
      if (!url && isImageTask(task) && task.execution !== "credits") {
        const withResults=await accountApi(account,"GET",`/jobs/${taskId}?with_results=true`,null,{timeoutMs:120000}).catch(()=>null);
        if (withResults) url=findImageUrl(withResults);
      }
      if (!url) throw new Error(`任务完成但没有取到${isImageTask(task) ? "图片" : "视频"} URL`);
      task.output = url;
      task.status = cloud.applies(task) ? "视频转存中" : `${account.email} 已完成`;
      log(`${account.email} 任务完成 ${taskId}`);
      // Persist the provider result independently of the often much slower download.
      await saveState();
      if (cloud.applies(task)) {
        cloud.status(task);
        return;
      }
      try {
        const local = await ensureTaskVideoFile(task);
        log(`已自动下载：${local}`);
      } catch (error) {
        log(`自动下载失败：${friendlyError(error)}`);
      }
      await saveState();
      return;
    }
  }
  throw new Error("轮询超时");
}

async function openBrowser(port, focus = false) {
  if (await cdpAvailable(port)) {
    if (shouldActivateBrowser(focus)) {
      backgroundedPorts.delete(port);
      await activateHiggsfieldTab(port);
    } else if (!backgroundedPorts.has(port)) {
      if (await minimizeBrowserWindow(port)) backgroundedPorts.add(port);
    }
    return;
  }
  const custom = String(process.env.HIGGSFIELD_BROWSER || "").trim();
  const home = process.env.HOME || "";
  const candidates = [
    ...(custom ? [custom] : []),
    ...(process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          ...(home ? [path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")] : []),
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
          ]),
  ];
  const exe = candidates.find((item) => existsSync(item));
  if (!exe) throw new Error("没有找到 Chrome 或 Edge，请先安装 Google Chrome 或 Microsoft Edge");
  const profile = path.join(ROOT, `higgsfield-debug-profile-${port}`);
  await mkdir(profile, { recursive: true });
  spawn(exe, browserLaunchArgs(port, profile, HIGGSFIELD_URL, focus),
    { cwd: PROCESS_CWD, detached: true, windowsHide: true, stdio: "ignore" }).unref();
  if (!focus) log(`${browserLabel(port)} 已最小化启动，用于额度、上传和生成请求，无需操作`);
  await waitForHiggsfieldPage(port, 8000);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  if (shouldActivateBrowser(focus)) {
    backgroundedPorts.delete(port);
    await activateHiggsfieldTab(port);
  } else {
    if (await minimizeBrowserWindow(port)) backgroundedPorts.add(port);
  }
}

async function captureBrowser(port) {
  if (!(await ensureHiggsfieldPage(port))) throw new Error(`${browserLabel(port)} 未找到 Higgsfield 页面`);
  spawn(nodeScriptRunner(), [CAPTURE_SCRIPT, String(port)], nodeScriptSpawnOptions({ cwd: PROCESS_CWD, detached: true, windowsHide: true, stdio: "ignore" })).unref();
}

const downloads = new WeakMap();
const downloadErrors = new WeakMap();
const cloud = createDelivery(deliveryConfig(DATA_DIR), {save:saveState,local:ensureTaskVideoFile,log});

async function readableTaskFile(file, task) {
  if (!file) return false;
  let fd;
  try {
    fd = await open(file, "r");
    const head = Buffer.alloc(64);
    const {bytesRead} = await fd.read(head, 0, head.length, 0);
    return bytesRead >= 12 && Boolean(outputFileType(head.subarray(0,bytesRead),task));
  } catch { return false; }
  finally { await fd?.close(); }
}

function ensureTaskVideoFile(task) {
  if (downloads.has(task)) return downloads.get(task);
  const pending = downloadTaskVideo(task).then(file => {
    downloadErrors.delete(task);
    return file;
  }, error => {
    downloadErrors.set(task, { count:(downloadErrors.get(task)?.count || 0) + 1, retryAt:Date.now()+15000 });
    throw error;
  }).finally(() => downloads.delete(task));
  downloads.set(task, pending);
  return pending;
}

async function downloadTaskVideo(task) {
  if (await readableTaskFile(task.localOutput,task)) return task.localOutput;
  if (!task.output) throw new Error(`没有可预览的${isImageTask(task) ? "图片" : "视频"}地址`);
  if (task.cloudTransfer && !isImageTask(task)) {
    const target=await rangedFile(task,DOWNLOAD_DIR);
    if(target){task.localOutput=target;await saveState();return target}
  }
  const response = await fetch(task.output, {signal:AbortSignal.timeout(180000)});
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`下载预览文件失败 HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const kind=outputFileType(bytes,task);
  if (bytes.length < 64 || !kind) throw new Error(`下载内容不是有效的${isImageTask(task) ? "图片" : "MP4 视频"}文件`);
  const target = path.join(isImageTask(task) ? path.join(ROOT,"下载图片") : DOWNLOAD_DIR,
    `higgsfield_${task.taskId || task.id}.${kind.extension}`);
  await mkdir(path.dirname(target),{recursive:true});
  const tmp = target + "." + randomUUID() + ".part";
  try {
    await writeFile(tmp, bytes, {flag:"wx"});
    if (task.deleted) throw new Error("任务已删除");
    await rename(tmp, target);
  } finally { await unlink(tmp).catch(()=>{}); }
  task.localOutput = target;
  await saveState();
  return target;
}

function openWithDefaultPlayer(file) {
  if (process.platform === "darwin") {
    spawn("open", [file], { cwd: PROCESS_CWD, detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (process.platform !== "win32") {
    spawn("xdg-open", [file], { cwd: PROCESS_CWD, detached: true, stdio: "ignore" }).unref();
    return;
  }
  spawn("cmd.exe", ["/c", "start", "", file], {
    cwd: PROCESS_CWD,
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  }).unref();

  const titleHint = path.basename(file, path.extname(file));
  const script = [
    "Start-Sleep -Milliseconds 1200",
    "$shell = New-Object -ComObject WScript.Shell",
    `$null = $shell.AppActivate(${JSON.stringify(titleHint)})`,
  ].join("; ");
  spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script], {
    cwd: PROCESS_CWD,
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  }).unref();
}

const handleAccountWindow = accountWindows(accountList, {port: WEB_PORT});
const updater = createUpdater({
  installRoot: ROOT, dataDir: DATA_DIR, port: WEB_PORT,
  busy: () => state.runningTasks.size > 0 || state.submitQueue.length > 0 ||
    state.dispatchingTasks || Boolean(state.activeTurnstile) ||
    parallelBatch.summary().checking || PORTS.some((port) => proxyQueues[port].pending > 0),
});
async function handleApi(req, res, url) {
  if (url.pathname === "/api/update/status" && req.method === "GET") return json(res, await updater.status());
  if (url.pathname === "/api/update/check" && req.method === "GET") {
    try { return json(res, await updater.check()); }
    catch (error) { return json(res, { error: `检查 GitHub 更新失败：${error.message}` }, 502); }
  }
  if (url.pathname === "/api/update/apply") {
    if (req.method !== "POST" || req.headers.origin !== `http://${req.headers.host}` ||
        req.headers["x-workbench-action"] !== "install-update" ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
      return json(res, { error: "请从本机工作台发起更新" }, 403);
    }
    try {
      const result = await updater.apply();
      json(res, result);
      if (result.restart) setTimeout(() => process.exit(0), 800).unref();
      return;
    } catch (error) {
      return json(res, { error: error.message || "更新失败" }, error.status || 500);
    }
  }
  const failurePath=url.pathname.match(/^\/api\/tasks\/([^/]+)\/failure-detail$/);
  if(failurePath) {
    if(req.method!=="POST" || req.headers.origin!=="http://"+req.headers.host ||
       req.headers["x-workbench-action"]!=="failure-detail" ||
       !/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))
      return json(res,{error:"请从本机工作台查看失败详情。"},403);
    const t=state.tasks.find(x=>x.id===failurePath[1] && !x.deleted);
    if(!t) return json(res,{error:"任务不存在。"},404);
    if(!taskFailed(t) || !t.taskId || t.output || t.retryAt || state.runningTasks.has(t.id) ||
       checkingFailures.has(t.id) || (t.execution && !["import","credits"].includes(t.execution)))
      return json(res,{error:"只能查询已结束的失败任务，请勿重复点击。"},409);
    const a=taskAccount(t);
    if(!a || a.status==="invalid" || (t.accountEmail && t.accountEmail.toLowerCase()!==a.email?.toLowerCase()))
      return json(res,{error:"原任务账号不可用，已保留上次记录。"},409);
    const job=t.taskId;
    checkingFailures.add(t.id);
    try {
      let data;
      try { data=await readJob(t,a,job); }
      catch { return json(res,{error:"未能读取平台任务详情，已保留上次记录。"},502); }
      if(t.deleted || t.taskId!==job || t.output || !taskFailed(t) || state.runningTasks.has(t.id) || !state.tasks.includes(t))
        return json(res,{error:"任务已变化，请刷新列表。"},409);
      const failure=generationFailure(data);
      if(!failure) return json(res,{error:"平台当前未返回失败状态。请使用「轮询」核对进度。"},409);
      await recordFailure(t,a,failure);
      if(isWaitingRetry(t)) armWake();
      return json(res,{failure});
    } finally {checkingFailures.delete(t.id);}
  }
  if (url.pathname==="/api/queue/retry-policy" || /^\/api\/tasks\/[^/]+\/cancel-retry$/.test(url.pathname)) {
    if (req.method!=="POST" || req.headers.origin!=="http://"+req.headers.host ||
        req.headers["x-workbench-action"]!=="queue-policy" ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"]||"")) return json(res,{error:"请从本机工作台操作。"},403);
    if(url.pathname.endsWith("/cancel-retry")){
      const t=state.tasks.find(x=>x.id===url.pathname.split("/")[3]);
      // A 429 can already be visible while the previous worker is saving its
      // final state. beginAttempt clears retryAt before any new submission.
      if(!t || !isWaitingRetry(t)) return json(res,{error:"任务已不在重试等待中。"},409);
      state.submitQueue=state.submitQueue.filter(id=>id!==t.id);
      clearRetry(t);
      deferTask(t,"已手动停止重试，可重新提交。");
      armWake();
      await saveState();
      return json(res,{ok:true});
    }
    let policy;
    try { policy=parsePolicy(await parseJsonBody(req)); } catch {}
    if(!policy) return json(res,{error:"重试次数须为 0–9 的整数，间隔为 10–3600 秒的整数。"},400);
    state.retryPolicy=policy;
    await saveState();
    return json(res,{ok:true,retryPolicy:policy});
  }
  if (url.pathname === "/api/account-window") return handleAccountWindow(req,res);
  if (url.pathname === "/api/local-key") {
    if (req.method === "GET") return json(res, localKeys.status());
    if (req.method !== "POST" || req.headers.origin !== "http://" + req.headers.host ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "") ||
        req.headers["x-workbench-action"] !== "manage-local-key") {
      return json(res, { error: "请从本机 API 密钥页面操作。" }, 403);
    }
    let input;
    try { input = await parseJsonBody(req); } catch { return json(res, { error: "请求格式有误。" }, 400); }
    try { return json(res, await localKeys.change(input?.action, input?.version)); }
    catch (e) { return json(res, { error: e.status ? e.message : "无法更新密钥。" }, e.status || 500); }
  }
  if (url.pathname === "/api/firefox/quick-connect") {
    if (!existsSync(quickEntry)) return json(res, {error:"缺少一键连接组件。"}, 503);
    quickLauncher ??= await import(quickEntry.href);
    return quickLauncher.launchFirefox(req, res, json);
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/assets/") && url.pathname.endsWith("/preview")) {
    const id = decodeURIComponent(url.pathname.split("/")[3]);
    const found = assetById(id);
    if (!found) return notFound(res);
    const resolvedPath = await resolveStoredPath(found.asset.path, UPLOAD_DIR);
    if (resolvedPath !== found.asset.path) {
      found.asset.path = resolvedPath;
      saveState().catch(() => {});
    }
    try {
      await stat(resolvedPath);
    } catch {
      return notFound(res);
    }
    res.writeHead(200, { "Content-Type": contentType(resolvedPath), "Cache-Control": "no-store" });
    return pipeFile(res, resolvedPath);
  }
  if (req.method === "GET" && url.pathname === "/api/state") {
    const ports = {};
    for (const port of PORTS) {
      const connected = await cdpAvailable(port);
      let hasPage = false;
      if (connected) {
        try {
          hasPage = hasHiggsfieldPage(await cdpTargets(port));
        } catch {}
      }
      ports[port] = { connected, hasPage, pending: proxyQueues[port].pending };
    }
    if (state.submitQueue.length && !state.dispatchingTasks && !updater.isWorking()) {
      dispatchTaskQueue().catch((error) => log(`队列调度失败：${friendlyError(error)}`));
    }
    return json(res, {
      assets: state.assets,
      tasks: state.tasks,
      parallelSubmit: parallelBatch.summary(),
      retryPolicy: state.retryPolicy,
      logs: state.logs,
      accounts: accountList(),
      accountHealth: accountHealthSummary(accountList()),
      officialLogin: official.state(),
      browserImport: browserImport.state(),
      firefoxManifest: path.resolve(ROOT, "..", "Firefox-DE", "18666", "manifest.json"),
      firefoxQuickConnect: WEB_PORT === 18666 && existsSync(quickEntry),
      accountWindows: true,
      firefoxLaunch: quickLauncher?.firefoxLaunchStatus() ?? null,
      creditModels,
      ports,
      activeTurnstile: state.activeTurnstile,
      models: Object.fromEntries(
        MODEL_ORDER.map((key) => [
          key,
          {
            label: MODELS[key].label,
            output: MODELS[key].output || "video",
            resolutions: MODELS[key].resolutions,
            minDuration: MODELS[key].minDuration,
            maxDuration: MODELS[key].maxDuration,
          },
        ]),
      ),
    });
  }
  if (req.method === "POST" && url.pathname === "/api/turnstile/focus") {
    const ok = await focusTurnstilePopup();
    return json(res, { ok });
  }
  if (req.method === "POST" && url.pathname === "/api/turnstile/cancel") {
    const ok = cancelTurnstilePopup();
    return json(res, { ok });
  }
  if (req.method === "POST" && url.pathname === "/api/firefox/sync") {
    if (Number(req.headers["content-length"] || 0) > 65536) return json(res, { error: "次数数据过大" }, 413);
    let body;
    try { body = await parseJsonBody(req); } catch { return json(res, {error:"次数数据格式错误"}, 400); }
    return json(res, await firefox.sync(body));
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/browser-import/")) {
    if (req.headers.origin !== "http://" + req.headers.host ||
        req.headers["x-workbench-action"] !== "browser-login-import" ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || ""))
      return json(res, { error: "请从本机账号页面发起浏览器登录。" }, 403);
    try { await parseJsonBody(req); } catch { return json(res, { error: "登录请求格式错误。" }, 400); }
    if (url.pathname === "/api/browser-import/start") await browserImport.start();
    else if (url.pathname === "/api/browser-import/cancel") browserImport.cancel();
    else return notFound(res);
    return json(res, browserImport.state());
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/official/")) {
    if (url.pathname === "/api/official/web-sync" || url.pathname === "/api/official/web-cancel") {
      const { id } = await parseJsonBody(req);
      const account = officialAccount(id);
      if (!account) return notFound(res);
      if (url.pathname.endsWith("cancel")) webSync.cancel(id);
      else if (!webSync.status(id).webSyncing) webSync.start(account).catch(() => {});
      return json(res, { ok: true });
    }
    if (url.pathname === "/api/official/login") {
      const {firefoxId} = await parseJsonBody(req);
      const selected = firefoxId == null ? null : firefox.find(firefoxId);
      if (firefoxId != null && !selected) return json(res,{error:"Firefox 账号已移除，请重新同步。"},409);
      official.start(selected?.email);
    }
    else if (url.pathname === "/api/official/cancel") official.cancel();
    else if (url.pathname === "/api/official/workspace") official.choose((await parseJsonBody(req)).index);
    else return notFound(res);
    return json(res, official.state());
  }
  if (req.method === "POST" && url.pathname === "/api/accounts/import") {
    const body = await parseJsonBody(req);
    const items = Array.isArray(body.items) ? body.items : [{ name: body.name || "", text: body.text || "" }];
    let added = 0;
    let updated = 0;
    let invalid = 0;
    const touched = [];
    for (const item of items) {
      const parsed = parseCookieImport(item?.text || "", item?.name || "");
      if (!parsed) {
        invalid += 1;
        continue;
      }
      const index = state.accounts.findIndex((account) => accountKey(account) === accountKey(parsed));
      if (index >= 0) {
        const merged = { ...state.accounts[index], ...parsed, addedAt: state.accounts[index].addedAt || parsed.addedAt };
        merged.lastError = "";
        state.accounts[index] = merged;
        touched.push(merged);
        updated += 1;
      } else {
        state.accounts.push(parsed);
        touched.push(parsed);
        added += 1;
      }
    }
    await saveAccounts();
    log(`导入 Cookie 账号：新增 ${added}，更新 ${updated}，无效 ${invalid}`);
    for (const account of touched) {
      refreshAccountInfo(account).catch((error) => log(`${account.email} 查询额度失败：${friendlyError(error)}`));
    }
    return json(res, { ok: true, added, updated, invalid, accounts: accountList() });
  }
  if (url.pathname === "/api/accounts/export") {
    if(req.method!=="POST" || req.headers.origin!=="http://"+req.headers.host ||
       req.headers["x-workbench-action"]!=="account-export" ||
       !/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))
      return json(res,{error:"请从本机账号页面导出。"},403);
    let body;
    try { body=await parseJsonBody(req); } catch { return json(res,{error:"导出范围格式错误。"},400); }
    const ids=Array.isArray(body.ids)?body.ids.filter(id=>typeof id==="string"&&id):[];
    if(!ids.length || new Set(ids).size!==ids.length) return json(res,{error:"请选择要导出的账号。"},400);
    const selected=ids.map(id=>state.accounts.find(a=>publicAccountId(a)===id));
    if(selected.some(a=>!a)) return json(res,{error:"账号列表已变化，请刷新后重新导出。"},409);
    const files=selected.map((account,index)=>({id:ids[index],...exportAccountBackup(account)}));
    log(`导出账号备份：${files.length} 个`);
    return json(res,{ok:true,files});
  }
  if (req.method === "POST" && url.pathname === "/api/accounts/check") {
    const { id } = await parseJsonBody(req);
    if (isFirefoxId(id)) return json(res, {error:"请在对应的 Firefox 窗口点击「同步次数」。"}, 409);
    if (isOfficialId(id)) {
      await official.refresh(id);
      return json(res, { ok: true, accounts: accountList() });
    }
    const accounts = id === undefined ? state.accounts : state.accounts.filter((a) => publicAccountId(a) === id);
    if (id !== undefined && !accounts.length) return notFound(res);
    log("开始查询账号积分与免费额度");
    for (const account of official.publicRecords()) {
      if (id === undefined && account.status !== "invalid") await official.refresh(account.id);
    }
    for (const account of accounts) {
      await refreshAccountInfo(account).catch(() => {});
      if (account.blockedModels && !account.lastError && !account.quotaError && account.status==="ok") {
        for (const model of Object.keys(account.blockedModels))
          if (account.freeGensMap?.[model]>0) delete account.blockedModels[model];
        await saveAccounts();
      }
    }
    log("账号额度查询完成");
    return json(res, { ok: true, accounts: accountList(), health: accountHealthSummary(accountList()) });
  }
  if (url.pathname === "/api/accounts/remove-unavailable") {
    if (req.method !== "POST" || req.headers.origin !== `http://${req.headers.host}` ||
        req.headers["x-workbench-action"] !== "remove-unavailable-accounts" ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
      return json(res, { error: "请从本机账号页面操作。" }, 403);
    }
    if (state.runningTasks.size || state.submitQueue.length || state.dispatchingTasks ||
        parallelBatch.summary().checking || accountChecks.size) {
      return json(res, { error: "任务或账号刷新正在运行，请等待完成后再清除。" }, 409);
    }
    const unavailable = state.accounts.filter((account) => isUnavailableAccount({ ...account, source: "import" }));
    if (!unavailable.length) return json(res, { ok: true, removed: 0, accounts: accountList(),
      health: accountHealthSummary(accountList()) });
    await accountWrites;
    const backupDir = path.join(DATA_DIR, "unavailable-removal-backups");
    await mkdir(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, `accounts-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.json`);
    await copyFile(ACCOUNTS_FILE, backupPath);
    const previous = state.accounts;
    state.accounts = previous.filter((account) => !unavailable.includes(account));
    await saveAccounts();
    const saved = JSON.parse(await readFile(ACCOUNTS_FILE, "utf8"));
    if (!Array.isArray(saved.accounts) || saved.accounts.length !== state.accounts.length) {
      state.accounts = previous;
      throw new Error("删除结果未能写入账号文件，原文件已备份，请检查磁盘。");
    }
    log(`已清除 ${unavailable.length} 个异常账号，本地原始账号列表已备份`);
    return json(res, { ok: true, removed: unavailable.length, accounts: accountList(),
      health: accountHealthSummary(accountList()) });
  }
  if (req.method === "POST" && url.pathname === "/api/accounts/clear") {
    await firefox.clear();
    for (const account of official.publicRecords()) {
      await webSync.disconnect(account.id);
      await official.remove(account.id);
    }
    state.accounts = [];
    await saveAccounts();
    log("已清空本地账号列表");
    return json(res, { ok: true, accounts: [] });
  }
  if (req.method === "DELETE" && url.pathname.startsWith("/api/accounts/")) {
    const id = decodeURIComponent(url.pathname.split("/").pop());
    if (isFirefoxId(id)) {
      await firefox.remove(id);
      return json(res, {ok:true, accounts:accountList()});
    }
    if (isOfficialId(id)) {
      await webSync.disconnect(id);
      await official.remove(id);
      return json(res, { ok: true, accounts: accountList() });
    }
    state.accounts = state.accounts.filter((account) => publicAccountId(account) !== id);
    await saveAccounts();
    log("已删除账号");
    return json(res, { ok: true, accounts: accountList() });
  }
  if (req.method === "POST" && url.pathname === "/api/browser/open") {
    const { port } = await parseJsonBody(req);
    await openBrowser(Number(port), true);
    log(`${browserLabel(port)} 已打开`);
    return json(res, { ok: true });
  }
  if (req.method === "POST" && url.pathname === "/api/browser/capture") {
    const { port } = await parseJsonBody(req);
    await captureBrowser(Number(port));
    log(`${browserLabel(port)} 已开始监听钥匙`);
    return json(res, { ok: true });
  }
  if (req.method === "POST" && url.pathname === "/api/assets/upload") {
    const parts = parseMultipart(await readBody(req), req.headers["content-type"]);
    const forcedKind = parts.find((part) => part.name === "kind" && !part.filename)?.data?.toString("utf8") || "";
    const added = [];
    for (const part of parts.filter((p) => p.filename)) {
      const name = sanitizeFilename(part.filename);
      const kind = extToKind(name);
      if (forcedKind && kind !== forcedKind) continue;
      if (!["image", "audio", "video"].includes(kind)) continue;
      const id = randomUUID();
      const saved = path.join(UPLOAD_DIR, `${id}_${name}`);
      await writeFile(saved, part.data);
      const asset = { id, kind, name, path: saved, higgsfield: {}, createdAt: Date.now() };
      state.assets[kind].push(asset);
      added.push(asset);
    }
    await saveState();
    log(`素材已添加 ${added.length} 个`);
    return json(res, { ok: true, added });
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/assets/") && url.pathname.endsWith("/rename")) {
    const id = decodeURIComponent(url.pathname.split("/")[3]);
    const found = assetById(id);
    if (!found) throw new Error("素材不存在");
    const body = await parseJsonBody(req);
    found.asset.title = String(body.title || found.asset.name || "").trim() || found.asset.name;
    await saveState();
    return json(res, { ok: true, asset: found.asset });
  }
  if (req.method === "DELETE" && url.pathname.startsWith("/api/assets/")) {
    const id = decodeURIComponent(url.pathname.split("/").pop());
    let removed = false;
    for (const kind of ["image", "audio", "video"]) {
      const before = state.assets[kind].length;
      state.assets[kind] = state.assets[kind].filter((item) => item.id !== id);
      if (state.assets[kind].length !== before) removed = true;
    }
    for (const task of state.tasks) {
      task.images = (task.images || []).filter((item) => item !== id);
      task.audios = (task.audios || []).filter((item) => item !== id);
      task.videos = (task.videos || []).filter((item) => item !== id);
    }
    await saveState();
    if (removed) log("素材已删除");
    return json(res, { ok: true });
  }
  if (req.method === "POST" && url.pathname === "/api/tasks") {
    const body = await parseJsonBody(req);
    const localRequest = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
    const uiAutoSubmit = localRequest &&
      req.headers["x-workbench-action"] === "ui-auto-submit" &&
      req.headers.origin === "http://" + req.headers.host &&
      /^application\/json(?:;|$)/i.test(req.headers["content-type"] || "");
    const apiAutoSubmit = localRequest && req.headers["x-workbench-action"] === "api-auto-submit";
    const autoSubmit = body.autoSubmit === true && (uiAutoSubmit || apiAutoSubmit);
    if (body.autoSubmit === true && !autoSubmit)
      return json(res, { error: "自动提交只允许从本机工作台或已认证的 API 网关发起。" }, 403);
    const requestId = req.headers["idempotency-key"];
    let requestMeta;
    if (requestId) {
      const requestHash = createHash("sha256").update(requestId).digest("hex");
      const bodyHash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
      const previous = state.tasks.find(t => !t.deleted && t.requestHash === requestHash);
      if (previous) {
        if (previous.bodyHash !== bodyHash) return json(res, {error:"幂等键与原任务参数不一致。"}, 409);
        await saveState();
        return json(res, {ok:true, task:previous, replayed:true});
      }
      requestMeta = { requestHash, bodyHash };
    }
    const execution = body.execution || "import";
    if (!["import", "credits", "web", "firefox"].includes(execution)) return json(res, { error: "请选择任务方式。" }, 400);
    if (autoSubmit && execution !== "import")
      return json(res, { error: "仅文件导入账号支持自动提交；官网和积分任务仍需确认。" }, 400);
    const assigned = execution === "import" ? null : execution === "firefox" ? firefox.find(body.accountId) : officialAccount(body.accountId);
    if (execution !== "import" && !assigned) return json(res, { error: "请选择一个已授权账号。" }, 400);
    if (execution === "credits" && !creditModels.includes(body.model)) return json(res, { error: "该模型请使用官网确认。" }, 400);
    const model = String(body.model || "seedance_2_6");
    const spec = MODELS[model];
    if (!spec) throw new Error("不支持的模型：" + model);
    const resolution = spec.resolutions.includes(String(body.resolution || "").toUpperCase())
      ? String(body.resolution).toUpperCase()
      : spec.resolutions[0];
    const duration = spec.output === "image" ? 0 :
      Math.max(spec.minDuration, Math.min(spec.maxDuration, Number(body.duration || 5)));
    const task = {
      id: randomUUID(),
      model,
      modelLabel: spec.label,
      prompt: body.prompt || "",
      rawPrompt: body.rawPrompt || body.prompt || "",
      images: body.images || [],
      audios: body.audios || [],
      videos: body.videos || [],
      ratio: body.ratio || "9:16",
      resolution,
      duration: String(duration),
      klingMode: String(body.klingMode || "frames"),
      genjutsuMode: body.genjutsuMode === "replace" ? "replace" : "motion",
      animeStyle: String(body.animeStyle || ""),
      animePalette: String(body.animePalette || ""),
      animeTempo: String(body.animeTempo || "auto"),
      animeDirection: String(body.animeDirection || "auto"),
      animeLanguage: String(body.animeLanguage || ""),
      animeFps: Number(body.animeFps || 24),
      ...requestMeta,
      ...(apiAutoSubmit && cloud.enabled && spec.output !== "image" ? {cloudTransfer:true} : {}),
      execution,
      autoSubmit,
      accountId: assigned?.id || "",
      accountEmail: assigned?.email || "",
      status: "待提交",
      createdAt: Date.now(),
      output: "",
      error: "",
    };
    state.tasks.push(task);
    if (autoSubmit) enqueueTask(task);
    await saveState();
    log(`已添加任务：${spec.label}，${autoSubmit ? `${uiAutoSubmit ? "工作台" : "API"}自动入队，按免费额度分配账号` : assigned ? (execution === "credits" ? "等待确认积分" : "等待官网确认") : "提交时自动分配文件导入账号"}`);
    if (autoSubmit) dispatchTaskQueue().catch((error) => log(`队列调度失败：${friendlyError(error)}`));
    return json(res, { ok: true, task });
  }
  if (req.method === "POST" && url.pathname === "/api/tasks/submit-batch") {
    if (req.headers.origin !== "http://" + req.headers.host ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "") ||
        req.headers["x-workbench-action"] !== "parallel-free")
      return json(res,{error:"请从本机工作台确认并行提交。"},403);
    const body = await parseJsonBody(req);
    if (body?.freeOnly !== true) return json(res,{error:"本入口仅允许免费批次。"},400);
    try { return json(res,await parallelBatch.submit(body.ids)); }
    catch (error) { return json(res,{error:error.status ? error.message : "无法保存批次，请核对任务列表。"},error.status || 500); }
  }
  if (req.method === "POST" && url.pathname === "/api/tasks/resume-all") {
    let resumed = 0;
    for (const task of state.tasks) {
      if (task.deleted || taskDone(task) || !task.taskId || state.runningTasks.has(task.id)) continue;
      const account = taskAccount(task);
      if (account && resumePollingTask(task, account)) resumed += 1;
    }
    await saveState();
    log(`批量恢复未完成任务轮询：已启动 ${resumed} 条`);
    return json(res, { ok: true, resumed });
  }
  if (req.method === "POST" && url.pathname === "/api/tasks/clear") {
    for (const task of state.tasks) {
      if (task) task.deleted = true;
      if (task) creditJobs.forget(task.id);
    }
    state.submitQueue = [];
    state.tasks = [];
    armWake();
    cancelTurnstilePopup();
    await saveState();
    log("已清空任务列表");
    return json(res, { ok: true });
  }
  if (req.method === "DELETE" && url.pathname.startsWith("/api/tasks/")) {
    const id = decodeURIComponent(url.pathname.split("/").pop());
    const task = state.tasks.find((item) => item.id === id);
    if (task) task.deleted = true;
    creditJobs.forget(id);
    state.submitQueue = state.submitQueue.filter((item) => item !== id);
    state.tasks = state.tasks.filter((item) => item.id !== id);
    armWake();
    await saveState();
    log("任务已删除，排队中任务会自动取消");
    return json(res, { ok: true });
  }
  if (req.method === "POST" && /^\/api\/tasks\/[^/]+\/(quote|web-done)$/.test(url.pathname)) {
    const task = state.tasks.find((item) => item.id === url.pathname.split("/")[3]);
    if (!task || task.deleted) return notFound(res);
    if (url.pathname.endsWith("/web-done")) {
      if (!["web","firefox"].includes(task.execution) || task.status !== "等待官网确认") return json(res, { error: "请先打开对应的官网任务。" }, 409);
      task.status = "官网已完成";
      await saveState();
      const account = taskAccount(task);
      if (task.execution === "web" && account && !webSync.status(account.id).webSyncing) webSync.start(account).catch(() => {});
      return json(res, { ok: true });
    }
    if (task.execution !== "credits" || !taskAccount(task) || task.taskId || state.runningTasks.has(task.id) || state.submitQueue.includes(task.id)) {
      return json(res, { error: "当前任务无法估价，请检查授权账号和任务状态。" }, 409);
    }
    return json(res, await creditJobs.quote(task));
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/tasks/") && url.pathname.endsWith("/submit")) {
    const id = url.pathname.split("/")[3];
    const task = state.tasks.find((item) => item.id === id);
    if (!task) throw new Error("任务不存在");
    if (task.retryAt || task.taskId || task.output || task.deleted || state.submitQueue.includes(task.id))
      return json(res,{error:"任务已经提交、排队或正在等待重试，请勿重复提交。"},409);
    if (task.freeOnly) return json(res,{error:"该任务仅限免费，请从工作台使用并行提交。"},409);
    if (state.runningTasks.has(task.id)) {
      log("任务正在运行中，不再重复提交");
      return json(res, { ok: true, task });
    }
    if (!MODELS[task.model]) throw new Error("旧任务未绑定新模型，请删除后重新创建任务");
    if (task.execution === "firefox") {
      const account = firefox.find(task.accountId);
      if (!account || account.email !== task.accountEmail || task.status === "官网已完成") return json(res,{error:"该任务已完成或原 Firefox 账号已移除。"},409);
      const opened = await parseJsonBody(req);
      if (opened?.opened !== true || opened.email !== account.email) return json(res,{error:"请先在对应的 Firefox 窗口打开官网任务。"},409);
      task.status = "等待官网确认";
      task.error = "";
      await saveState();
      return json(res,{ok:true});
    }
    if (task.execution === "web" || task.execution === "credits") {
      const account = taskAccount(task);
      if (!account) return json(res, { error: "已关联账号发生变化，请重新选择账号。" }, 409);
      if (task.execution === "web") {
        if (webSync.status(account.id).webSyncing) return json(res, { error: "该账号正在同步，请稍后再打开任务。" }, 409);
        task.status = "等待官网确认";
        task.error = "";
        webSync.start(account, task).catch(async (error) => {
          if (!task.deleted && task.status === "等待官网确认") {
            task.error = error.message;
            task.status = "打开官网失败";
            await saveState();
          }
        });
        await saveState();
        return json(res, { ok: true });
      }
      if (task.taskId || state.submitQueue.includes(task.id)) return json(res, { error: "该任务已提交，请勿重复操作。" }, 409);
      const { token } = await parseJsonBody(req);
      creditJobs.approve(task, token);
      task.error = "";
      enqueueTask(task);
      await saveState();
      dispatchTaskQueue().catch((error) => log(friendlyError(error)));
      return json(res, { ok: true });
    }
    if (!state.accounts.some((a) => ["ok", "unchecked"].includes(a.status))) {
      return json(res, { error: "没有可用的文件导入账号。请编辑任务，选择官方授权账号。" }, 409);
    }
    clearRetry(task);
    task.status = "任务排队";
    task.deleted = false;
    task.taskId = "";
    task.accountId = "";
    task.accountEmail = "";
    task.error = "";
    task.output = "";
    delete task.cloudReadyUntil; delete task.transferFailures; delete task.transferRetryAt;
    enqueueTask(task);
    await saveState();
    log("手动提交任务，自动分配空闲账号");
    dispatchTaskQueue().catch((error) => log(`队列调度失败：${friendlyError(error)}`));
    return json(res, { ok: true, task });
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/tasks/") && url.pathname.endsWith("/poll")) {
    const id = url.pathname.split("/")[3];
    const task = state.tasks.find((item) => item.id === id);
    if (!task) throw new Error("任务不存在");
    if (!task.taskId) throw new Error("这个任务还没有 taskId，先提交一次");
    if(checkingFailures.has(id)) return json(res,{error:"正在核对失败详情。"},409);
    const account = taskAccount(task);
    if (!account) throw new Error("该任务未绑定账号，无法轮询（旧任务请重新提交）");
    if (state.runningTasks.has(task.id)) return json(res, { ok: true, task });
    log(`${account.email} 继续轮询 task_id=${task.taskId}`);
    state.runningTasks.add(task.id);
    (async () => {
      try {
        await pollTask(task, account, task.taskId);
      } catch (error) {
        if (!task.deleted) {
          task.status = `${account.email} 轮询失败`;
          task.error = friendlyError(error);
          await saveState();
          log(`${account.email} 轮询失败：${task.error}`);
        }
      } finally {
        state.runningTasks.delete(task.id);
      }
    })();
    return json(res, { ok: true, task });
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/tasks/") && url.pathname.endsWith("/download")) {
    const id = url.pathname.split("/")[3];
    const task = state.tasks.find((item) => item.id === id);
    if (!task?.output) throw new Error("没有可下载的文件地址");
    const target = await ensureTaskVideoFile(task);
    log(`生成文件已下载：${target}`);
    return json(res, { ok: true, path: target });
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/tasks/") && url.pathname.endsWith("/preview")) {
    const id = url.pathname.split("/")[3];
    const task = state.tasks.find((item) => item.id === id);
    if (!task?.output) throw new Error("没有可预览的文件地址");
    const target = await ensureTaskVideoFile(task);
    openWithDefaultPlayer(target);
    log(`已调用默认播放器预览：${target}`);
    return json(res, { ok: true, path: target });
  }
  if (req.method === "GET" && /^\/api\/tasks\/[0-9a-f-]{36}\/file-status$/.test(url.pathname)) {
    const task = state.tasks.find(t => t.id === url.pathname.split("/")[3] && !t.deleted);
    if (!task?.output) return json(res, { ready:false });
    if (cloud.applies(task) && task.cloudReadyUntil>Date.now()) return json(res,cloud.status(task));
    if (await readableTaskFile(task.localOutput,task)) return json(res, { ready:true });
    if (cloud.applies(task)) return json(res,cloud.status(task));
    const failure = downloadErrors.get(task);
    if (downloads.has(task)) return json(res, { ready:false });
    if (failure?.count >= 3) return json(res, { ready:false, failed:true });
    if (!failure || Date.now() >= failure.retryAt)
      void ensureTaskVideoFile(task).catch(()=>log("生成文件暂未就绪，等待下载重试"));
    return json(res, { ready:false });
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/tasks/") && url.pathname.endsWith("/file")) {
    const id = url.pathname.split("/")[3];
    const task = state.tasks.find((item) => item.id === id);
    if (!task?.output) throw new Error("没有可保存的视频地址");
    const target = await ensureTaskVideoFile(task);
    const name = path.basename(target);
    const fileType = isImageTask(task) ? ({
      ".png":"image/png",".jpg":"image/jpeg",".webp":"image/webp",
    }[path.extname(target).toLowerCase()]) : "video/mp4";
    if (!fileType) throw new Error("生成文件格式不正确");
    const inline = url.searchParams.get("inline") === "1";
    const { size } = await stat(target);
    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Number(match[2]) : size - 1;
        if (start >= 0 && end >= start && end < size) {
          res.writeHead(206, {
            "Content-Type": fileType,
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${size}`,
            "Accept-Ranges": "bytes",
            "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(name)}"`,
            "Cache-Control": "no-store",
          });
          return pipeFile(res, target, { start, end });
        }
      }
    }
    res.writeHead(200, {
      "Content-Type": fileType,
      "Content-Length": String(size),
      "Accept-Ranges": "bytes",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(name)}"`,
      "Cache-Control": "no-store",
    });
    return pipeFile(res, target);
  }
  return notFound(res);
}

const guideFiles = new Set(["API调用文档.html", "API调用文档.md", "openapi.json", "gateway.mjs",
  "client.py", "request.json", "verify.py", "verification/sdk-test.log", "verification/README.md",
  "frame.mjs", "verification/frame-test.log"]);
async function serveStatic(req, res, url) {
  if (url.pathname.startsWith("/api-guide/")) {
    const name = decodeURIComponent(url.pathname.slice("/api-guide/".length));
    if (!guideFiles.has(name)) return notFound(res);
    const file = path.join(__dirname, "../OpenAI-API", name);
    if (!existsSync(file)) return notFound(res);
    const type = name.endsWith(".html") ? "text/html" : name.endsWith(".json") ? "application/json" : "text/plain";
    res.writeHead(200, { "Content-Type": type + "; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    return pipeFile(res, file);
  }
  let file = url.pathname === "/" ? path.join(PUBLIC, "index.html") : path.join(PUBLIC, decodeURIComponent(url.pathname));
  if (!file.startsWith(PUBLIC)) return notFound(res);
  try {
    await stat(file);
    res.writeHead(200, { "Content-Type": contentType(file) });
    pipeFile(res, file);
  } catch {
    notFound(res);
  }
}

process.on("uncaughtException", (error) => {
  log(`未捕获异常：${error?.stack || error?.message || error}`);
});

process.on("unhandledRejection", (reason) => {
  log(`未处理 Promise 异常：${reason?.stack || reason?.message || reason}`);
});

const server = createServer(async (req, res) => {
  try {
    res.setHeader("X-Frame-Options", "DENY");
    const host = req.headers.host;
    if (host !== `127.0.0.1:${WEB_PORT}` && host !== `localhost:${WEB_PORT}`) return json(res, { error: "仅限本机访问" }, 403);
    const url = new URL(req.url, `http://${host}`);
    if (url.pathname.startsWith("/api/") && req.headers.origin && req.headers.origin !== `http://${host}`) {
      return json(res, { error: "不接受跨站请求" }, 403);
    }
    if (updater.isWorking() && !["GET", "HEAD"].includes(req.method) &&
        url.pathname !== "/api/update/apply") {
      return json(res, { error: "正在更新程序，请稍后重试" }, 503);
    }
    if ((url.pathname.startsWith("/api/official/") || url.pathname.startsWith("/api/firefox/")) && (!req.headers.origin || !req.headers["content-type"]?.startsWith("application/json"))) {
      return json(res, { error: "请从本地账号页面发起登录" }, 403);
    }
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    return await serveStatic(req, res, url);
  } catch (error) {
    if (error instanceof LoginError) return json(res, { error: error.message }, 400);
    log(`错误：${error.message || error}`);
    return json(res, { error: error.message || String(error) }, 500);
  }
});

server.on("error", (error) => {
  if (error?.code === "EADDRINUSE") {
    log(`端口 ${WEB_PORT} 已被占用，服务可能已在运行：http://127.0.0.1:${WEB_PORT}`);
    return;
  }
  log(`HTTP 服务异常：${error?.message || error}`);
});

server.listen(WEB_PORT, "127.0.0.1", () => {
  void localKeys.restore();
  log(`Higgsfield Web 版已启动：http://127.0.0.1:${WEB_PORT}`);
  restoreQueuedTasks().catch((error) => log(`恢复排队任务失败：${friendlyError(error)}`));
});
