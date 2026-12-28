import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { LoginError } from "./official-cli.mjs";
import { quotaMap } from "./account-quota.mjs";

const fail = message => new LoginError("firefox", message);
export const isFirefoxId = id => typeof id === "string" && /^firefox:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

function emailOf(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw fail("未读到有效的官网邮箱。");
  return email;
}

export function cleanCounts(value) {
  if (!value || Array.isArray(value) || typeof value !== "object") throw fail("官网没有返回可用次数，已保留上次记录。");
  const fields = Object.keys(value);
  if (!fields.length || fields.length > 500 || fields.some(k => !/^[a-z0-9][a-z0-9_.-]{0,98}$/i.test(k) ||
      ["constructor","prototype"].includes(k) || !Number.isSafeInteger(value[k]) || value[k] < 0)) {
    throw fail("模型次数格式异常，已保留上次记录。");
  }
  return quotaMap(value);
}

// Snapshots are display data only. Never treat a website email as permission to submit a paid job.
export async function firefoxAccounts(directory) {
  const file = path.join(directory, "firefox-accounts.json");
  let rows = [], damaged = false, pending = Promise.resolve();
  try {
    const saved = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(saved)) throw fail("记录格式错误");
    rows = saved.map(r => {
      if (!isFirefoxId(r.id) || !Number.isSafeInteger(r.addedAt) || !Number.isFinite(Date.parse(r.freeCheckedAt))) throw fail("记录格式错误");
      return {id:r.id, email:emailOf(r.email), addedAt:r.addedAt, freeCheckedAt:r.freeCheckedAt, freeGensMap:cleanCounts(r.freeGensMap)};
    });
    if (new Set(rows.map(r => r.email)).size !== rows.length || new Set(rows.map(r => r.id)).size !== rows.length) throw fail("记录重复");
  } catch (error) {
    if (error.code !== "ENOENT") damaged = true;
    rows = [];
  }
  function change(fn) {
    const result = pending.then(async () => {
      if (damaged) throw fail("Firefox 账号记录无法读取，已保留原文件。");
      const next = fn(rows);
      await writeFile(file + ".tmp",JSON.stringify(next,null,2),"utf8");
      await rename(file + ".tmp",file);
      rows = next;
      return rows[0];
    });
    pending = result.catch(() => {});
    return result;
  }
  return {
    list(official = []) {
      return rows.map(r => {
        const linked = official.find(a => a.email === r.email && a.status === "ok");
        return {...r, source:"firefox", status:"snapshot", plan:linked?.plan || "", credits:linked?.credits ?? null,
          officialId:linked?.id || "", workspace:linked?.workspace || ""};
      });
    },
    find(id) { return rows.find(r => r.id === id); },
    async sync(input) {
      const email = emailOf(input?.email);
      const freeGensMap = cleanCounts(input.freeGensMap);
      const target = input.id;
      const record = await change(current => {
        const prev = current.find(r => r.email === email);
        if (target != null && (!isFirefoxId(target) || prev?.id !== target)) throw fail("Firefox 邮箱和所选账号不一致或记录已删除，未覆盖额度。");
        const r = {id:prev?.id || "firefox:" + randomUUID(),email,addedAt:prev?.addedAt || Date.now(),
          freeCheckedAt:new Date().toISOString(),freeGensMap};
        return [r,...current.filter(a => a !== prev)];
      });
      return {id:record.id, count:Object.keys(record.freeGensMap).length};
    },
    remove(id) { return change(current => current.filter(r => r.id !== id)); },
    clear() { return change(() => []); },
  };
}
