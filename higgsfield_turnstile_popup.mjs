import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

// 用法: node higgsfield_turnstile_popup.mjs <cdpPort>
// stdin: { title, subtitle, sitekey, action, timeoutMs, profileDir }
// 在本地调试浏览器中弹出一个极简无地址栏的 higgsfield.ai 小窗（--app 模式），
// 仅展示真实 Cloudflare Turnstile 验证框，用户点击完成后自动关闭并输出 { ok: true, token }。

const port = Number(process.argv[2] || 19222);
const POPUP_URL = "https://higgsfield.ai/robots.txt?hf_turnstile_popup=1";
const POPUP_TITLE = "Higgsfield 人机验证";
const POPUP_WIDTH = 324;
const POPUP_HEIGHT = 132;

let stdin = "";
for await (const chunk of process.stdin) stdin += chunk;
const input = stdin.trim() ? JSON.parse(stdin) : {};
const config = {
  title: String(input.title || POPUP_TITLE),
  subtitle: String(input.subtitle || ""),
  sitekey: String(input.sitekey || "0x4AAAAAAECZc_NDMiIk3vPg"),
  action: String(input.action || "turnstile-spin-v1"),
  timeoutMs: Math.max(15000, Number(input.timeoutMs || 180000)),
  profileDir: String(input.profileDir || path.resolve(process.cwd(), `higgsfield-debug-profile-${port}`)),
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findBrowserExecutable() {
  const custom = String(process.env.HIGGSFIELD_BROWSER || "").trim();
  if (custom && fs.existsSync(custom)) return custom;
  const home = process.env.HOME || "";
  const candidates = process.platform === "darwin"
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
        ];
  return candidates.find((item) => fs.existsSync(item)) || "";
}

function connectWebSocket(wsUrl) {
  const targetUrl = new URL(wsUrl);
  const socket = net.createConnection(Number(targetUrl.port), targetUrl.hostname);
  const key = crypto.randomBytes(16).toString("base64");
  let handshaken = false;
  let buffer = Buffer.alloc(0);
  let seq = 0;
  let closed = false;
  const callbacks = new Map();

  function failAll(error) {
    for (const cb of callbacks.values()) cb.reject(error);
    callbacks.clear();
  }

  function writeFrame(text, opcode = 0x81) {
    if (closed || socket.destroyed) return;
    const payloadBuffer = Buffer.from(text);
    let header;
    if (payloadBuffer.length < 126) {
      header = Buffer.alloc(6);
      header[0] = opcode;
      header[1] = 0x80 | payloadBuffer.length;
      crypto.randomBytes(4).copy(header, 2);
    } else if (payloadBuffer.length < 65536) {
      header = Buffer.alloc(8);
      header[0] = opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payloadBuffer.length, 2);
      crypto.randomBytes(4).copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = opcode;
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
        writeFrame(framePayload.toString("utf8"), 0x8a);
        continue;
      }
      if (opcode === 8) {
        closed = true;
        socket.end();
        failAll(new Error("WebSocket closed"));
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
          const cb = callbacks.get(msg.id);
          callbacks.delete(msg.id);
          if (msg.error) cb.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else cb.resolve(msg);
        }
      }
    }
  }

  const ready = new Promise((resolve, reject) => {
    socket.on("connect", () => {
      socket.write(
        [
          `GET ${targetUrl.pathname}${targetUrl.search} HTTP/1.1`,
          `Host: ${targetUrl.host}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n"),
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
    socket.on("error", (err) => {
      closed = true;
      reject(err);
      failAll(err);
    });
    socket.on("close", () => {
      closed = true;
      failAll(new Error("WebSocket disconnected"));
    });
  });

  return {
    ready,
    send(command, params = {}) {
      if (closed) return Promise.reject(new Error("WebSocket closed"));
      const id = ++seq;
      const promise = new Promise((resolve, reject) => callbacks.set(id, { resolve, reject }));
      writeFrame(JSON.stringify({ id, method: command, params }));
      return promise;
    },
    close() {
      closed = true;
      try {
        socket.end();
      } catch {}
    },
  };
}

function focusPopupWindow(titleHint) {
  if (process.platform === "darwin") {
    const osa = 'try\ntell application "Google Chrome" to activate\nend try\ntry\ntell application "Microsoft Edge" to activate\nend try';
    spawn("osascript", ["-e", osa], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (process.platform !== "win32") return;
  const script = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class WinFocus {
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
$hwnd = [WinFocus]::FindByTitle(${JSON.stringify(titleHint)})
if ($hwnd -ne [IntPtr]::Zero) {
  [WinFocus]::ShowWindowAsync($hwnd, 9) | Out-Null
  [WinFocus]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
  [WinFocus]::SetForegroundWindow($hwnd) | Out-Null
}
`;
  spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  }).unref();
}

function escapeHtml(text) {
  return String(text || "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function buildPopupHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(config.title)}</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #14151a;
      color: #e5e7eb;
      font-family: "Microsoft YaHei UI", system-ui, sans-serif;
      overflow: hidden;
    }
    .wrap {
      height: 100%;
      padding: 6px 8px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    #cf-turnstile-slot {
      width: 300px;
      min-height: 65px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .bar {
      width: 300px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
      line-height: 16px;
    }
    .status {
      color: #fbbf24;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }
    .status.ok { color: #4ade80; }
    .status.err { color: #f87171; }
    .ops {
      display: flex;
      gap: 8px;
      flex-shrink: 0;
    }
    .ops button {
      border: 0;
      background: transparent;
      color: #9ca3af;
      font: inherit;
      font-size: 11px;
      padding: 0;
      cursor: pointer;
    }
    .ops button:hover { color: #fff; text-decoration: underline; }
    .ops button.cancel:hover { color: #fca5a5; }
  </style>
</head>
<body>
  <div class="wrap">
    <div id="cf-turnstile-slot"></div>
    <div class="bar">
      <span id="cf-status" class="status">加载验证框...</span>
      <span class="ops">
        <button id="cf-reload" type="button">刷新</button>
        <button id="cf-cancel" class="cancel" type="button">取消</button>
      </span>
    </div>
  </div>
</body>
</html>`;
}

let browserWs = null;
let pageWs = null;
let createdTargetId = "";

async function cleanupTarget() {
  if (pageWs) {
    pageWs.close();
    pageWs = null;
  }
  if (browserWs && createdTargetId) {
    try {
      await browserWs.send("Target.closeTarget", { targetId: createdTargetId });
    } catch {}
    createdTargetId = "";
  }
  if (browserWs) {
    browserWs.close();
    browserWs = null;
  }
}

process.on("SIGTERM", async () => {
  await cleanupTarget();
  process.exit(130);
});
process.on("SIGINT", async () => {
  await cleanupTarget();
  process.exit(130);
});

async function openTinyPopupTarget() {
  const exe = findBrowserExecutable();
  if (exe && config.profileDir) {
    try {
      spawn(
        exe,
        [
          `--user-data-dir=${config.profileDir}`,
          `--app=${POPUP_URL}`,
          `--window-size=${POPUP_WIDTH},${POPUP_HEIGHT}`,
        ],
        { detached: true, windowsHide: true, stdio: "ignore" },
      ).unref();

      for (let i = 0; i < 20; i++) {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2500) })).json();
        const found = targets.find((t) => t.type === "page" && /hf_turnstile_popup/i.test(String(t.url || "")) && t.webSocketDebuggerUrl);
        if (found) return found;
        await sleep(120);
      }
    } catch {}
  }

  // 兜底：若 --app 启动未命中，使用 CDP 新建小窗
  const created = await browserWs.send("Target.createTarget", {
    url: POPUP_URL,
    newWindow: true,
    width: POPUP_WIDTH,
    height: POPUP_HEIGHT + 50,
  });
  const targetId = String(created?.result?.targetId || "");
  if (!targetId) throw new Error("创建人机验证小窗失败");

  for (let i = 0; i < 20; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2500) })).json();
    const found = targets.find((t) => t.id === targetId && t.webSocketDebuggerUrl);
    if (found) return found;
    await sleep(120);
  }
  throw new Error("未找到新创建的人机验证小窗");
}

async function main() {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
  if (!version?.webSocketDebuggerUrl) {
    throw new Error(`端口 ${port} 未提供浏览器级 CDP 地址`);
  }
  browserWs = connectWebSocket(version.webSocketDebuggerUrl);
  await browserWs.ready;

  // 关闭之前残留的同名验证弹窗
  try {
    const oldTargets = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2500) })).json();
    for (const item of oldTargets) {
      if (item.type === "page" && /hf_turnstile_popup/i.test(String(item.url || ""))) {
        await browserWs.send("Target.closeTarget", { targetId: item.id }).catch(() => {});
      }
    }
  } catch {}

  const pageTarget = await openTinyPopupTarget();
  createdTargetId = String(pageTarget.id);

  pageWs = connectWebSocket(pageTarget.webSocketDebuggerUrl);
  await pageWs.ready;
  await pageWs.send("Page.enable");

  // 等待导航到 higgsfield.ai 域下
  for (let i = 0; i < 40; i++) {
    const check = await pageWs.send("Runtime.evaluate", {
      expression: "({ host: location.hostname, ready: document.readyState })",
      returnByValue: true,
    });
    const val = check?.result?.result?.value;
    if (val && String(val.host || "").endsWith("higgsfield.ai") && val.ready !== "loading") break;
    await sleep(150);
  }

  // 强制调整为极小尺寸并居中显示
  try {
    const scr = await pageWs.send("Runtime.evaluate", {
      expression: "({ w: screen.availWidth || 1920, h: screen.availHeight || 1080 })",
      returnByValue: true,
    });
    const sw = Number(scr?.result?.result?.value?.w || 1920);
    const sh = Number(scr?.result?.result?.value?.h || 1080);
    const left = Math.max(20, Math.round((sw - POPUP_WIDTH) / 2));
    const top = Math.max(20, Math.round((sh - POPUP_HEIGHT) / 2));
    const win = await browserWs.send("Browser.getWindowForTarget", { targetId: createdTargetId });
    const windowId = win?.result?.windowId;
    if (windowId != null) {
      await browserWs.send("Browser.setWindowBounds", {
        windowId,
        bounds: { left, top, width: POPUP_WIDTH, height: POPUP_HEIGHT, windowState: "normal" },
      });
    }
  } catch {}

  const tree = await pageWs.send("Page.getFrameTree");
  const frameId = tree?.result?.frameTree?.frame?.id;
  if (!frameId) throw new Error("获取弹窗页面 Frame 失败");

  await pageWs.send("Page.setDocumentContent", {
    frameId,
    html: buildPopupHtml(),
  });

  const mountExpr = `(() => {
    window.__HF_TURNSTILE_RESULT = null;
    const sitekey = ${JSON.stringify(config.sitekey)};
    const action = ${JSON.stringify(config.action)};
    const statusEl = document.getElementById("cf-status");
    const slotEl = document.getElementById("cf-turnstile-slot");
    const reloadBtn = document.getElementById("cf-reload");
    const cancelBtn = document.getElementById("cf-cancel");
    let widgetId = null;

    function setStatus(text, cls) {
      if (!statusEl) return;
      statusEl.textContent = text;
      statusEl.className = "status" + (cls ? " " + cls : "");
    }

    function renderWidget() {
      if (!window.turnstile || !slotEl) return;
      try {
        if (widgetId !== null) {
          window.turnstile.remove(widgetId);
          widgetId = null;
        }
      } catch {}
      slotEl.innerHTML = "";
      setStatus("请点击上方验证框", "");
      widgetId = window.turnstile.render(slotEl, {
        sitekey,
        action,
        theme: "dark",
        size: "normal",
        callback: (token) => {
          setStatus("验证通过，提交中...", "ok");
          window.__HF_TURNSTILE_RESULT = { status: "ok", token: String(token || "") };
        },
        "error-callback": (code) => {
          setStatus("验证出错(" + code + ")，点刷新重试", "err");
        },
        "expired-callback": () => {
          setStatus("已过期，请重点", "err");
          try { if (widgetId !== null) window.turnstile.reset(widgetId); } catch {}
        },
        "timeout-callback": () => {
          setStatus("验证超时，请重点", "err");
          try { if (widgetId !== null) window.turnstile.reset(widgetId); } catch {}
        },
      });
    }

    if (cancelBtn) {
      cancelBtn.onclick = () => {
        setStatus("已取消", "err");
        window.__HF_TURNSTILE_RESULT = { status: "cancelled" };
      };
    }
    if (reloadBtn) {
      reloadBtn.onclick = () => {
        if (window.turnstile) renderWidget();
        else loadScript();
      };
    }

    function loadScript() {
      if (window.turnstile) {
        renderWidget();
        return;
      }
      setStatus("加载验证框...", "");
      const old = document.getElementById("cf-turnstile-api-script");
      if (old) old.remove();
      const s = document.createElement("script");
      s.id = "cf-turnstile-api-script";
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.defer = true;
      s.onload = () => {
        if (window.turnstile) renderWidget();
        else setStatus("未初始化，请点刷新", "err");
      };
      s.onerror = () => {
        setStatus("脚本加载失败，请点刷新", "err");
      };
      document.head.appendChild(s);
    }

    loadScript();
    return true;
  })()`;

  await pageWs.send("Runtime.evaluate", { expression: mountExpr, returnByValue: true });
  await pageWs.send("Page.bringToFront").catch(() => {});
  focusPopupWindow(config.title);
  setTimeout(() => focusPopupWindow(config.title), 300);

  const deadline = Date.now() + config.timeoutMs;
  while (Date.now() < deadline) {
    let evalRes;
    try {
      evalRes = await pageWs.send("Runtime.evaluate", {
        expression: "window.__HF_TURNSTILE_RESULT",
        returnByValue: true,
      });
    } catch {
      await cleanupTarget();
      console.log(JSON.stringify({ ok: false, cancelled: true, error: "验证小窗已关闭" }));
      process.exit(0);
    }
    const val = evalRes?.result?.result?.value;
    if (val && val.status === "ok" && val.token) {
      await sleep(200);
      await cleanupTarget();
      console.log(JSON.stringify({ ok: true, token: val.token }));
      process.exit(0);
    }
    if (val && val.status === "cancelled") {
      await cleanupTarget();
      console.log(JSON.stringify({ ok: false, cancelled: true, error: "已取消人机验证" }));
      process.exit(0);
    }
    await sleep(300);
  }

  await cleanupTarget();
  console.log(JSON.stringify({ ok: false, timeout: true, error: "等待人机验证超时" }));
  process.exit(0);
}

main().catch(async (error) => {
  await cleanupTarget();
  console.error(error?.message || String(error));
  process.exit(5);
});
