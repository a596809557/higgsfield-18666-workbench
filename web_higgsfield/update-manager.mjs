import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const SOURCE_REPOSITORY = "a596809557/higgsfield-18666-workbench";
const STATE_NAME = "source-update-state.json";
const BLOCKED = new Set(["data", "uploads", "backups", "node", "node_modules", ".git", "verification", "user-data", "下载视频", "下载图片", "导出"]);
const ROOT_FILES = new Set([
  "README.md", "Windows使用说明.txt", "启动_Higgsfield_Web_Node版.bat",
  "cdp_capture_higgsfield.mjs", "higgsfield_account_api.mjs",
  "higgsfield_browser_api.mjs", "higgsfield_turnstile_popup.mjs",
]);

function safeSourcePath(relative) {
  const parts = relative.split(/[\\/]+/);
  if (!relative || parts.some((part) => !part || part === "." || part === ".." || BLOCKED.has(part.toLowerCase()))) return false;
  if (ROOT_FILES.has(relative)) return true;
  if (parts[0] === "web_higgsfield") return parts.length > 1 && !parts.some((part) => part.startsWith("."));
  if (parts[0] === "OpenAI-API") return parts.length > 1 && !parts.some((part) => part.startsWith("."));
  return false;
}

export async function sourceFiles(sourceRoot) {
  const files = [];
  async function visit(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!safeSourcePath(relative) && !["web_higgsfield", "OpenAI-API"].includes(relative)) continue;
      if (entry.isSymbolicLink()) throw new Error("更新包包含不允许的链接");
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), relative);
      else if (entry.isFile() && safeSourcePath(relative)) files.push(relative);
    }
  }
  await visit(sourceRoot);
  if (!files.includes("web_higgsfield/server.mjs") || !files.includes("web_higgsfield/public/index.html") ||
      !files.includes("web_higgsfield/update-manager.mjs") || !files.includes("web_higgsfield/update-restart.mjs") ||
      files.length > 5000) throw new Error("更新包内容不完整或异常");
  return files.sort();
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function request(url, headers = {}, timeoutMs = 45_000) {
  const response = await fetch(url, {
    headers: { "User-Agent": "Higgsfield-18666-Updater", ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  if (!response.ok) throw new Error(`GitHub 返回 HTTP ${response.status}`);
  return response;
}

async function latestCommit() {
  const response = await request(`https://api.github.com/repos/${SOURCE_REPOSITORY}/commits/main`, {
    Accept: "application/vnd.github+json",
  });
  const value = await response.json();
  if (!/^[a-f0-9]{40}$/i.test(value.sha || "")) throw new Error("GitHub 未返回有效版本号");
  return value.sha.toLowerCase();
}

async function downloadArchive(sha, destination) {
  const response = await request(`https://codeload.github.com/${SOURCE_REPOSITORY}/zip/${sha}`, {}, 240_000);
  const size = Number(response.headers.get("content-length") || 0);
  if (size > 100_000_000) throw new Error("更新包超过 100 MB");
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > 100_000_000) throw new Error("更新包超过 100 MB");
    chunks.push(chunk);
  }
  await writeFile(destination, Buffer.concat(chunks));
}

function powershellQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function run(command, args, options = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], ...options });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (data) => { stdout = (stdout + data.toString()).slice(-3000); });
    child.stderr?.on("data", (data) => { stderr = (stderr + data.toString()).slice(-3000); });
    child.on("error", reject);
    const timeout = setTimeout(() => child.kill(), 120_000);
    child.on("close", (code) => {
      clearTimeout(timeout);
      code === 0 ? resolve() : reject(new Error((stderr || stdout).trim() || `${command} 退出码 ${code}`));
    });
  });
}

async function verifySource(root, nodePath) {
  for (const relative of [
    "web_higgsfield/server.mjs", "web_higgsfield/update-manager.mjs",
    "web_higgsfield/update-restart.mjs", "web_higgsfield/public/app.js",
  ]) await run(nodePath, ["--check", path.join(root, relative)]);
  const tests = path.join(root, "web_higgsfield", "test");
  const entries = (await readdir(tests)).filter((name) => name.endsWith(".test.mjs"));
  if (!entries.length) throw new Error("更新包缺少自动化测试");
  await run(nodePath, ["--test", ...entries.map((entry) => path.join(tests, entry))], {
    cwd: path.join(root, "web_higgsfield"),
  });
}

export async function restoreBackup(manifestPath) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  for (const entry of [...manifest.files].reverse()) {
    const target = path.join(manifest.installRoot, ...entry.relative.split("/"));
    if (entry.existed) {
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(manifest.backupRoot, ...entry.relative.split("/")), target);
    } else {
      const { unlink } = await import("node:fs/promises");
      await unlink(target).catch((error) => { if (error.code !== "ENOENT") throw error; });
    }
  }
  const stateFile = path.join(manifest.dataDir, STATE_NAME);
  if (manifest.previousState === null) {
    const { unlink } = await import("node:fs/promises");
    await unlink(stateFile).catch((error) => { if (error.code !== "ENOENT") throw error; });
  } else await writeFile(stateFile, manifest.previousState);
}

export async function replaceFiles(sourceRoot, installRoot, dataDir, sha) {
  const files = await sourceFiles(sourceRoot);
  const backupRoot = path.join(dataDir, "update-backups", `${Date.now()}-${sha.slice(0, 8)}`);
  await mkdir(backupRoot, { recursive: true });
  const stateFile = path.join(dataDir, STATE_NAME);
  const previousState = await readFile(stateFile, "utf8").catch(() => null);
  const entries = [];
  const changed = [];
  for (const relative of files) {
    const source = path.join(sourceRoot, ...relative.split("/"));
    const target = path.join(installRoot, ...relative.split("/"));
    const targetStat = await lstat(target).catch(() => null);
    if (targetStat && !targetStat.isFile()) throw new Error(`目标不是普通文件：${relative}`);
    if (targetStat && await sha256(source) === await sha256(target)) continue;
    changed.push({ relative, source, target, existed: Boolean(targetStat) });
  }
  const manifestPath = path.join(backupRoot, "manifest.json");
  for (const item of changed) {
    if (item.existed) {
      const backup = path.join(backupRoot, ...item.relative.split("/"));
      await mkdir(path.dirname(backup), { recursive: true });
      await copyFile(item.target, backup);
    }
    entries.push({ relative: item.relative, existed: item.existed });
  }
  const manifest = { installRoot, dataDir, backupRoot, previousState, files: entries, sha };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  try {
    for (const item of changed) {
      await mkdir(path.dirname(item.target), { recursive: true });
      const temp = `${item.target}.update-${randomUUID()}`;
      await copyFile(item.source, temp);
      await rename(temp, item.target);
    }
    await writeFile(stateFile, JSON.stringify({ sha, installedAt: new Date().toISOString(), changedFiles: changed.length }, null, 2));
  } catch (error) {
    await restoreBackup(manifestPath);
    throw error;
  }
  return { changedFiles: changed.length, manifestPath };
}

export function createUpdater({ installRoot, dataDir, nodePath = process.execPath, port, busy }) {
  let working = false;
  let restarting = false;
  const stateFile = path.join(dataDir, STATE_NAME);
  async function status() {
    const installed = await readFile(stateFile, "utf8").then(JSON.parse).catch(() => null);
    return { repository: `https://github.com/${SOURCE_REPOSITORY}`, current: installed?.sha || null,
      installedAt: installed?.installedAt || null, working, busy: Boolean(busy()) };
  }
  async function check() {
    const current = await status();
    const latest = await latestCommit();
    return { ...current, latest, updateAvailable: current.current !== latest };
  }
  async function apply() {
    if (working) throw Object.assign(new Error("已有更新正在进行"), { status: 409 });
    if (busy()) throw Object.assign(new Error("任务正在运行，请等待任务结束后再更新"), { status: 409 });
    working = true;
    let work;
    try {
      const sha = await latestCommit();
      const installed = await readFile(stateFile, "utf8").then(JSON.parse).catch(() => null);
      if (installed?.sha === sha) return { ok: true, sha, changedFiles: 0, restart: false };
      work = await mkdtemp(path.join(tmpdir(), "hf-up-"));
      const zip = path.join(work, "source.zip");
      const extracted = path.join(work, "extracted");
      await downloadArchive(sha, zip);
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath ${powershellQuote(zip)} -DestinationPath ${powershellQuote(extracted)} -ErrorAction Stop`]);
      const roots = (await readdir(extracted, { withFileTypes: true })).filter((entry) => entry.isDirectory());
      if (roots.length !== 1) throw new Error("更新包目录结构异常");
      const sourceRoot = path.join(extracted, roots[0].name);
      await sourceFiles(sourceRoot);
      await verifySource(sourceRoot, nodePath);
      if (busy()) throw Object.assign(new Error("下载期间有任务开始运行，已取消更新"), { status: 409 });
      const result = await replaceFiles(sourceRoot, installRoot, dataDir, sha);
      if (result.changedFiles) {
        const helper = path.join(installRoot, "web_higgsfield", "update-restart.mjs");
        const child = spawn(nodePath, [helper, String(process.pid), String(port), result.manifestPath, nodePath], {
          detached: true, windowsHide: true, stdio: "ignore", cwd: installRoot,
        });
        child.on("error", () => {});
        child.unref();
      }
      restarting = result.changedFiles > 0;
      return { ok: true, sha, changedFiles: result.changedFiles, restart: restarting };
    } finally {
      if (work && path.dirname(path.resolve(work)) === path.resolve(tmpdir()) &&
          path.basename(work).startsWith("hf-up-")) await rm(work, { recursive: true, force: true }).catch(() => {});
      if (!restarting) working = false;
    }
  }
  return { status, check, apply, isWorking: () => working };
}
