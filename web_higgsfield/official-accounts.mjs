import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { accountSummary, isOfficialId, listWorkspaces, LoginError, readSummary, runCli } from "./official-cli.mjs";

const messageFor = (error) => error instanceof LoginError ? error.message : "未能保存或同步账号，请检查本地目录权限和网络。";

// Official profiles are independent of file imports, even for the same email.
export async function officialAccounts(directory, run = runCli) {
  const file = path.join(directory, "official-accounts.json");
  let records = [];
  let loadFailed = false;
  try {
    const saved = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(saved)) throw new Error("invalid records");
    records = saved.map((item) => {
      if (!isOfficialId(item.id)) throw new Error("invalid account id");
      return {
        id: item.id, ...accountSummary(item), addedAt: item.addedAt, lastChecked: item.lastChecked,
        workspace: String(item.workspace || ""), status: item.status === "invalid" ? "invalid" : "ok",
        freeGensMap: item.freeGensMap ?? null, freeCheckedAt: item.freeCheckedAt || "",
      };
    });
  } catch (error) {
    if (error.code !== "ENOENT") loadFailed = true;
  }

  let writes = Promise.resolve();
  const checks = new Map();
  let attempt = null;
  let login = { phase: "idle" };
  const storageError = "官方账号记录无法读取，请检查 official-accounts.json。原文件已保留。";

  function update(change) {
    const current = writes.then(async () => {
      if (loadFailed) throw new LoginError("storage", storageError);
      const next = change(records);
      await writeFile(file + ".tmp", JSON.stringify(next, null, 2), "utf8");
      await rename(file + ".tmp", file);
      records = next;
    });
    writes = current.catch(() => {});
    return current;
  }

  function publicRecords() {
    return records.map((record) => ({ ...record, source: "official", checking: checks.has(record.id) }));
  }

  function end(job, result) {
    clearTimeout(job.timer);
    if (attempt === job) {
      attempt = null;
      login = result;
    }
  }

  async function logout(id) {
    await run(id, ["auth", "logout"]);
  }

  async function complete(job, workspace) {
    const { id, signal } = job;
    try {
      if (!workspace) {
        await run(id, ["auth", "login"], signal);
        signal.throwIfAborted();
      }
      login = { phase: "syncing" };
      let summary;
      if (!workspace) {
        try { summary = await readSummary(run, id, signal); }
        catch (error) {
          if (error.code !== "workspace") throw error;
          job.choices = await listWorkspaces(run, id, signal);
          signal.throwIfAborted();
          if (job.choices.length > 1) {
            login = { phase: "workspace", choices: job.choices.map((item) => item.name) };
            return;
          }
          workspace = job.choices[0];
        }
      }
      if (workspace) {
        await run(id, ["workspace", "set", workspace.id], signal);
        summary = await readSummary(run, id, signal);
      }
      signal.throwIfAborted();
      if (job.expectedEmail && job.expectedEmail !== summary.email) {
        throw new LoginError("mismatch", "授权邮箱与 Firefox 账号不一致。未关联，请在官网选择同一个账号。");
      }
      job.saving = true;
      clearTimeout(job.timer);
      let previous;
      await update((rows) => {
        previous = rows.find((row) => row.email === summary.email);
        const entry = {
          ...summary, id, addedAt: previous?.addedAt || Date.now(), lastChecked: Date.now(),
          workspace: workspace?.name || "", status: "ok",
          freeGensMap: previous?.freeGensMap ?? null, freeCheckedAt: previous?.freeCheckedAt || "",
        };
        return [entry, ...rows.filter((row) => row !== previous)];
      });
      end(job, { phase: "connected", email: summary.email });
      if (previous) logout(previous.id).catch(() => {});
    } catch (error) {
      end(job, { phase: "error", message: messageFor(error) });
      await logout(id).catch(() => {});
    }
  }

  function cancel(reason = "") {
    if (!attempt) { login = { phase: "idle" }; return; }
    if (attempt.saving) throw new LoginError("saving", "正在保存账号，请稍候。");
    const job = attempt;
    job.controller.abort();
    if (login.phase === "workspace") logout(job.id).catch(() => {});
    end(job, reason ? { phase: "error", message: reason } : { phase: "idle" });
  }

  function start(expectedEmail = "") {
    if (attempt) {
      if (attempt.expectedEmail !== expectedEmail) throw new LoginError("busy", "已有授权进行中，请先完成或取消。");
      return;
    }
    if (loadFailed) throw new LoginError("storage", storageError);
    const controller = new AbortController();
    const job = { id: `official:${randomUUID()}`, controller, signal: controller.signal, expectedEmail };
    attempt = job;
    job.timer = setTimeout(() => cancel("登录已超时，请重新发起授权。"), 300_000);
    job.timer.unref();
    login = { phase: "waiting" };
    void complete(job);
  }

  function choose(index) {
    if (login.phase !== "workspace" || !Number.isInteger(index) || !attempt?.choices[index]) {
      throw new LoginError("choice", "工作区无效或登录已超时。");
    }
    void complete(attempt, attempt.choices[index]);
  }

  async function refresh(id) {
    const current = records.find((row) => row.id === id);
    if (!current) throw new LoginError("unknown", "未找到官方账号。");
    if (checks.has(id)) return checks.get(id);
    const query = (async () => {
      let changes;
      try {
        const summary = await readSummary(run, id);
        if (summary.email !== current.email) throw new LoginError("expired", "账号已变更，请重新登录。");
        changes = { ...summary, status: "ok", lastChecked: Date.now(), lastError: "" };
      } catch (error) {
        changes = { lastError: messageFor(error), status: error.code === "expired" ? "invalid" : current.status };
      }
      await update((rows) => rows.map((row) => row.id === id ? { ...row, ...changes } : row));
    })().finally(() => checks.delete(id));
    checks.set(id, query);
    return query;
  }

  async function remove(id) {
    const removed = records.find((row) => row.id === id);
    if (!removed) throw new LoginError("unknown", "未找到官方账号。");
    if (checks.has(id)) await checks.get(id);
    await logout(id);
    await update((rows) => rows.filter((row) => row.id !== id));
    if (login.phase === "connected" && login.email === removed.email) login = { phase: "idle" };
  }

  async function saveWebQuota(account, { freeGensMap, freeCheckedAt }) {
    await update((rows) => {
      const current = rows.find((row) => row.id === account.id && row.email === account.email);
      if (!current) throw new LoginError("unknown", "所选账号已变更，请重新同步。");
      return rows.map((row) => row === current ? { ...row, freeGensMap, freeCheckedAt } : row);
    });
  }

  return {
    start, cancel, choose, refresh, remove, publicRecords, saveWebQuota,
    state: () => loadFailed ? { phase: "error", message: storageError } : login,
  };
}
