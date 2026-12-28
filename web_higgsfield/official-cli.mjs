import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const executable = fileURLToPath(new URL("./vendor/higgsfield/hf.exe", import.meta.url));
const base = path.join(process.env.LOCALAPPDATA || homedir(), "HiggsfieldWeb", "official");
const profileId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const workspaceId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,150}$/;

export class LoginError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function isOfficialId(value) {
  return typeof value === "string" && value.startsWith("official:") && profileId.test(value.slice(9));
}

// The CLI owns the OAuth callback, PKCE and local sign-in data. Never read its
// credentials file or return raw process output to the browser or server log.
export async function runCli(id, args, signal) {
  if (!isOfficialId(id)) throw new LoginError("profile", "无效的本地账号标识。");
  const home = path.join(base, id.slice(9));
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(HIGGSFIELD_|HF_|USERPROFILE$|APPDATA$|LOCALAPPDATA$|HOME$|XDG_CONFIG_HOME$)/i.test(key)) delete env[key];
  }
  Object.assign(env, { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, HOME: home, XDG_CONFIG_HOME: home });
  await mkdir(home, { recursive: true });
  const login = args[0] === "auth" && args[1] === "login";
  const timeout = login ? 300_000 : 30_000;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(executable, [...args, "--no-color"], {
      cwd: home, windowsHide: true, env, signal, timeout, maxBuffer: 512 * 1024, encoding: "utf8",
    }, (error, stdout, stderr) => {
      if (signal?.aborted) return reject(new LoginError("cancel", "已取消登录。"));
      if (error) {
        const diagnostic = stderr + "\n" + stdout;
        if (error.code === "ENOENT") return reject(new LoginError("missing", "缺少官方登录组件，请检查 vendor/higgsfield/hf.exe。"));
        if (error.killed || /timed out|timeout/i.test(diagnostic)) return reject(new LoginError("timeout", login ? "登录已超时，请重新发起授权。" : "查询超时，请检查网络后重试。"));
        if (/no workspace selected|workspace set <|select a workspace/i.test(diagnostic)) return reject(new LoginError("workspace", "请选择工作区。"));
        if (/access.denied|authorization denied|declined|cancelled/i.test(diagnostic)) return reject(new LoginError("denied", "未获得授权，可重新登录。"));
        if (/not authenticated|session expired|unauthorized|invalid.grant|sign in again/i.test(diagnostic)) return reject(new LoginError("expired", "授权已失效，请重新登录。"));
        return reject(new LoginError("service", login ? "官方登录未完成，请检查默认浏览器和网络后重试。" : "暂时无法连接 Higgsfield，请稍后重试。"));
      }
      if (!args.includes("--json")) return resolve();
      try { resolve(JSON.parse(stdout.trim())); }
      catch { reject(new LoginError("format", "无法解析官方返回的信息，请检查登录组件版本。")); }
    });
    child.stdin?.end();
  });
}

export function accountSummary(result) {
  const data = result?.data ?? result;
  const email = typeof data?.email === "string" ? data.email.trim().toLowerCase() : "";
  const plan = data?.subscription_plan_type ?? data?.plan_type ?? data?.plan;
  const credits = data?.credits ?? data?.available_credits;
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email) || email.length > 320) {
    throw new LoginError("format", "官方未返回有效邮箱，未关联账号。");
  }
  const numeric = typeof credits === "number" || (typeof credits === "string" && credits.trim());
  return {
    email,
    plan: typeof plan === "string" ? plan.slice(0, 80) : "",
    credits: numeric && Number.isFinite(Number(credits)) ? Number(credits) : null,
  };
}

export async function readSummary(run, id, signal) {
  return accountSummary(await run(id, ["account", "status", "--json"], signal));
}

export async function listWorkspaces(run, id, signal) {
  const result = await run(id, ["workspace", "list", "--json"], signal);
  const items = Array.isArray(result) ? result : result?.workspaces ?? result?.items ?? result?.data;
  const choices = Array.isArray(items) ? items.map((item, index) => ({
    id: item?.id ?? item?.workspace_id,
    name: String(item?.name || item?.workspace_name || `工作区 ${index + 1}`).slice(0, 100),
  })).filter((item) => typeof item.id === "string" && workspaceId.test(item.id)) : [];
  if (!choices.length) throw new LoginError("workspace-list", "未找到可用工作区，请在官网确认账号已完成设置。");
  return choices;
}
