import { randomBytes, randomUUID, createHash, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { createManagedGateway } from "../OpenAI-API/gateway.mjs";

const digest = key => createHash("sha256").update(key).digest();
const keyPattern = /^Bearer (hf-local-[\w-]{43})$/;
const failure = (status, message) => Object.assign(new Error(message), { status });

export function localKeyManager(directory, webPort, port) {
  const file = join(directory, "gateway-key.json");
  let current = null, listener = null, issue = "", busy = false, damaged = false;
  const validPort = Number.isInteger(port) && port > 0 && port <= 65535 && port !== webPort;

  function authorize(header) {
    const match = keyPattern.exec(header);
    return !!(match && current && timingSafeEqual(digest(match[1]), Buffer.from(current.digest, "hex")));
  }

  function status() {
    return {
      baseUrl: validPort ? "http://127.0.0.1:" + port + "/v1" : "",
      enabled: !!current, online: !!(current && listener?.listening),
      version: current?.version ?? null, suffix: current?.suffix ?? "", createdAt: current?.createdAt ?? null,
      problem: !validPort ? "此工作台未配置兼容端口。" : issue, unavailable: !validPort || damaged,
    };
  }

  function close() {
    const old = listener;
    listener = null;
    if (old) {
      old.close();
      old.closeAllConnections();
    }
  }

  async function start() {
    if (listener?.listening) return;
    if (!validPort) throw failure(409, "请检查兼容服务端口。");
    const server = createManagedGateway(authorize, webPort);
    try {
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
      server.on("error", () => {
        if (listener === server) { issue = "兼容服务异常，请重新启动。"; close(); }
      });
      listener = server;
      issue = "";
    } catch (e) {
      issue = e.code === "EADDRINUSE" ? "端口 " + port + " 已被占用。请先关闭单独启动的兼容服务，再重试。"
        : "无法启动兼容服务，请检查本机端口。";
      throw failure(409, issue);
    }
  }

  async function restore() {
    if (!validPort) return;
    busy = true;
    try {
      const saved = JSON.parse(await readFile(file, "utf8"));
      if (!/^[0-9a-f]{64}$/.test(saved?.digest) || !/^[\w-]{4}$/.test(saved?.suffix) ||
          !/^[0-9a-f-]{36}$/.test(saved?.version) || !Number.isSafeInteger(saved?.createdAt)) throw new Error();
      current = saved;
      await start();
    } catch (e) {
      if (e.code !== "ENOENT" && !current) {
        damaged = true;
        issue = "无法读取本机密钥配置。请检查数据目录和备份，原文件已保留。";
      }
    } finally { busy = false; }
  }

  async function change(action, version) {
    if (busy || damaged || !validPort) throw failure(409, issue || "服务正忙，请稍后重试。");
    if (version !== (current?.version ?? null)) throw failure(409, "密钥状态已变化，请确认最新状态后重试。");
    if (!["create","rotate","revoke","start"].includes(action)) throw failure(400, "不支持的操作。");
    if ((action === "create") === !!current) throw failure(409, "密钥状态已变化，请重新检查。");
    busy = true;
    try {
      if (action === "revoke") {
        await unlink(file).catch(e => { if (e.code !== "ENOENT") throw e; });
        current = null;
        issue = "";
        close();
        return status();
      }
      await start();
      if (action === "start") return status();
      const key = "hf-local-" + randomBytes(32).toString("base64url");
      const next = { version: randomUUID(), createdAt: Date.now(), suffix: key.slice(-4), digest: digest(key).toString("hex") };
      const tmp = file + "." + next.version + ".tmp";
      try {
        await writeFile(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
        await rename(tmp, file);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        if (!current) close();
        throw e;
      }
      current = next;
      return { ...status(), key };
    } catch (e) {
      if (e.status) throw e;
      throw failure(500, "密钥配置未能保存，请检查数据目录的写入权限。");
    } finally { busy = false; }
  }
  return { status, change, restore, close };
}
