import net from "node:net";
import crypto from "node:crypto";

const port = Number(process.env.HIGGSFIELD_CDP_PORT || process.argv[4] || 19222);
const TARGET = `http://127.0.0.1:${port}/json`;
const SITE = /higgsfield\.ai/i;
const method = String(process.argv[2] || "GET").toUpperCase();
const url = String(process.argv[3] || "");

if (!url) {
  console.error("Missing URL");
  process.exit(2);
}

let stdin = "";
for await (const chunk of process.stdin) stdin += chunk;
const payload = stdin.trim() ? JSON.parse(stdin) : null;

async function loadTargets() {
  const res = await fetch(TARGET);
  return await res.json();
}

function findHiggsfieldPage(targets) {
  return (
    targets.find((t) => t.type === "page" && SITE.test(String(t.url || ""))) ||
    targets.find((t) => SITE.test(String(t.url || "")))
  );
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
    } else {
      header = Buffer.alloc(8);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payloadBuffer.length, 2);
      crypto.randomBytes(4).copy(header, 4);
    }
    const maskOffset = payloadBuffer.length < 126 ? 2 : 4;
    const mask = header.subarray(maskOffset, maskOffset + 4);
    const masked = Buffer.alloc(payloadBuffer.length);
    for (let i = 0; i < payloadBuffer.length; i++) masked[i] = payloadBuffer[i] ^ mask[i % 4];
    socket.write(Buffer.concat([header, masked]));
  }

  function parseFrames() {
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f;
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
      if (buffer.length < offset + len) return;
      const framePayload = buffer.subarray(offset, offset + len);
      buffer = buffer.subarray(offset + len);
      if (opcode === 1) {
        const msg = JSON.parse(framePayload.toString("utf8"));
        if (msg.id && callbacks.has(msg.id)) {
          const { resolve, reject } = callbacks.get(msg.id);
          callbacks.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg);
        }
      }
      if (opcode === 8) socket.end();
      if (opcode === 9) writeFrame(framePayload.toString("utf8"));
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

const targets = await loadTargets();
const page = findHiggsfieldPage(targets);
if (!page) {
  console.error(`Higgsfield page was not found. Open Higgsfield with --remote-debugging-port=${port} first.`);
  process.exit(3);
}

const ws = connectWebSocket(page.webSocketDebuggerUrl);
await ws.ready;

const expression = `(async () => {
  const input = ${JSON.stringify({ method, url, payload })};
  let token = null;
  let waitMs = 0;
  while (waitMs < 5000) {
    try {
      if (window.Clerk?.session?.getToken) token = await window.Clerk.session.getToken();
    } catch {}
    if (token) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
    waitMs += 100;
  }
  const headers = { "Accept": "application/json, text/plain, */*" };
  if (input.payload !== null) headers["Content-Type"] = "application/json";
  if (token) headers["Authorization"] = "Bearer " + token;
  if (/^https:\\/\\/fnf\\.higgsfield\\.ai\\//.test(input.url)) {
    headers["hf-surface"] = "cinema_studio";
    const datadome = document.cookie.split("; ").find((item) => item.startsWith("datadome="))?.split("=").slice(1).join("=");
    if (datadome) headers["x-datadome-clientid"] = decodeURIComponent(datadome);
  }
  const response = await fetch(input.url, {
    method: input.method,
    headers,
    body: input.payload === null ? undefined : JSON.stringify(input.payload),
    credentials: "include"
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: response.ok, status: response.status, statusText: response.statusText, json, text };
})()`;

try {
  const reply = await ws.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  ws.close();
  if (reply.result?.exceptionDetails) {
    console.error(JSON.stringify(reply.result.exceptionDetails));
    process.exit(4);
  }
  console.log(JSON.stringify(reply.result?.result?.value ?? null));
} catch (err) {
  ws.close();
  console.error(err.message || String(err));
  process.exit(5);
}
