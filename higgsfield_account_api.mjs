import net from "node:net";
import crypto from "node:crypto";

// 用法: node higgsfield_account_api.mjs <cdpPort>
// stdin: { method, url, payload, token, realm, datadome }
// 在已打开的 higgsfield.ai 页面里使用显式 token / datadome 发起 fetch，
// 借用真实浏览器 TLS 指纹与网络环境通过 DataDome 校验（不依赖浏览器自身登录态）。

const port = Number(process.argv[2] || 19222);
const method = String(process.argv[3] || "GET").toUpperCase();
const url = String(process.argv[4] || "");
const argFile = process.argv[5] || "";
const SITE = /^https?:\/\/([a-z0-9-]+\.)*higgsfield\.ai(\/|$)/i;

let stdin = "";
if (argFile) {
  const { readFile } = await import("node:fs/promises");
  stdin = await readFile(argFile, "utf8");
} else {
  for await (const chunk of process.stdin) stdin += chunk;
}
const input = stdin.trim() ? JSON.parse(stdin) : {};
const request = {
  method: String(input.method || method || "GET").toUpperCase(),
  url: String(input.url || url || ""),
  payload: input.payload ?? null,
  token: String(input.token || ""),
  realm: String(input.realm || ""),
  datadome: String(input.datadome || ""),
  turnstileToken: String(input.turnstileToken || ""),
};
if (!request.url) {
  console.error("Missing URL");
  process.exit(2);
}

function connectWebSocket(wsUrl) {
  const targetUrl = new URL(wsUrl);
  const socket = net.createConnection(Number(targetUrl.port), targetUrl.hostname);
  const key = crypto.randomBytes(16).toString("base64");
  let handshaken = false;
  let buffer = Buffer.alloc(0);
  let seq = 0;
  const callbacks = new Map();

  function writeFrame(text) {
    const payloadBuffer = Buffer.from(text);
    let header;
    if (payloadBuffer.length < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x81;
      header[1] = 0x80 | payloadBuffer.length;
      crypto.randomBytes(4).copy(header, 2);
    } else if (payloadBuffer.length < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payloadBuffer.length, 2);
      crypto.randomBytes(4).copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x81;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payloadBuffer.length), 2);
      crypto.randomBytes(4).copy(header, 10);
    }
    const maskOffset = payloadBuffer.length < 126 ? 2 : payloadBuffer.length < 65536 ? 4 : 10;
    const mask = header.subarray(maskOffset, maskOffset + 4);
    const masked = Buffer.alloc(payloadBuffer.length);
    for (let i = 0; i < payloadBuffer.length; i++) masked[i] = payloadBuffer[i] ^ mask[i % 4];
    socket.write(Buffer.concat([header, masked]));
  }

  let fragments = [];
  function parseFrames() {
    while (buffer.length >= 2) {
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let len = buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buffer.length < 4) return;
        len = buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buffer.length < 10) return;
        len = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + len) return;
      const maskKey = masked ? buffer.subarray(offset, offset + 4) : null;
      offset += maskLen;
      let framePayload = buffer.subarray(offset, offset + len);
      buffer = buffer.subarray(offset + len);
      if (maskKey) {
        const unmasked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) unmasked[i] = framePayload[i] ^ maskKey[i % 4];
        framePayload = unmasked;
      }
      if (opcode === 9) {
        writeFrame(framePayload.toString("utf8"));
        continue;
      }
      if (opcode === 8) {
        socket.end();
        return;
      }
      if (opcode === 1 || opcode === 0) {
        fragments.push(framePayload);
        if (!fin) continue;
        const full = Buffer.concat(fragments);
        fragments = [];
        let msg;
        try {
          msg = JSON.parse(full.toString("utf8"));
        } catch {
          continue;
        }
        if (msg.id && callbacks.has(msg.id)) {
          const { resolve, reject } = callbacks.get(msg.id);
          callbacks.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg);
        }
      }
    }
  }

  const ready = new Promise((resolve, reject) => {
    socket.on("connect", () => {
      socket.write(
        `GET ${targetUrl.pathname}${targetUrl.search} HTTP/1.1\r\n` +
          `Host: ${targetUrl.host}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Key: ${key}\r\n` +
          "Sec-WebSocket-Version: 13\r\n\r\n",
      );
    });
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshaken) {
        const marker = buffer.indexOf("\r\n\r\n");
        if (marker === -1) return;
        const header = buffer.subarray(0, marker).toString("utf8");
        if (!/ 101 /.test(header)) {
          reject(new Error(header));
          return;
        }
        handshaken = true;
        buffer = buffer.subarray(marker + 4);
        resolve();
      }
      parseFrames();
    });
    socket.on("error", reject);
  });

  return {
    ready,
    send(command, params = {}) {
      const id = ++seq;
      const promise = new Promise((resolve, reject) => callbacks.set(id, { resolve, reject }));
      writeFrame(JSON.stringify({ id, method: command, params }));
      return promise;
    },
    close() {
      socket.end();
    },
  };
}

const expression = `(async () => {
  const input = ${JSON.stringify(request)};
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let i = 0; i < 20; i++) {
    const host = String(location.hostname || "");
    if (host.endsWith("higgsfield.ai") && document.readyState !== "loading" && document.body) break;
    await sleep(500);
  }
  const headers = { "Accept": "application/json, text/plain, */*" };
  if (input.payload !== null) headers["Content-Type"] = "application/json";
  if (input.token) headers["Authorization"] = "Bearer " + input.token;
  headers["origin"] = "https://higgsfield.ai";
  headers["referer"] = "https://higgsfield.ai/";
  headers["hf-platform"] = "windows";
  headers["hf-device"] = "desktop";
  if (input.realm) headers["hf-access-realm"] = JSON.stringify({ kind: "workspace", workspace_id: input.realm });
  if (input.datadome) {
    let dd = input.datadome;
    try { dd = decodeURIComponent(dd); } catch {}
    headers["x-datadome-clientid"] = dd;
  }
  if (input.turnstileToken) headers["hf-turnstile-response"] = input.turnstileToken;
  let lastError = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const response = await fetch(input.url, {
        method: input.method,
        headers,
        body: input.payload === null ? undefined : JSON.stringify(input.payload),
        credentials: "include",
      });
      const text = await response.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { ok: response.ok, status: response.status, statusText: response.statusText, json, text };
    } catch (error) {
      lastError = error;
      if (attempt < 9) await sleep(1500);
    }
  }
  return { ok: false, status: 0, statusText: "FETCH_ERROR", json: null, text: String(lastError && lastError.message || lastError || "Failed to fetch") };
})()`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastFailure = "";
for (let attempt = 0; attempt < 8; attempt++) {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2500) })).json();
    const pages = targets.filter((target) => target.type === "page" && !/hf_turnstile_popup/i.test(String(target.url || "")));
    const page =
      pages.find((target) => SITE.test(String(target.url || "")) && !/captcha/i.test(String(target.url || ""))) ||
      pages.find((target) => SITE.test(String(target.url || "")));
    if (!page) {
      lastFailure = `Higgsfield page was not found on port ${port}. Open Higgsfield in that browser first.`;
      await sleep(2000);
      continue;
    }
    const ws = connectWebSocket(page.webSocketDebuggerUrl);
    await ws.ready;
    let reply;
    try {
      reply = await ws.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    } finally {
      ws.close();
    }
    if (reply.result?.exceptionDetails) {
      lastFailure = JSON.stringify(reply.result.exceptionDetails);
      await sleep(2000);
      continue;
    }
    console.log(JSON.stringify(reply.result?.result?.value ?? null));
    process.exit(0);
  } catch (err) {
    lastFailure = err?.message || String(err);
    await sleep(2000);
  }
}
console.error(lastFailure || "账号接口调用失败");
process.exit(5);
