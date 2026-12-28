import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const firefox = fileURLToPath(new URL("../../Firefox-DE/core/firefox.exe", import.meta.url));
const root = path.join(process.env.LOCALAPPDATA || homedir(), "HiggsfieldWeb", "AccountWindows");
const settings = "https://higgsfield.ai/de/me/settings";
const keyOf = a => {
  const email = String(a.email || "").trim().toLowerCase();
  const key = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? "email:" + email : "account:" + a.id;
  return createHash("sha256").update(key).digest("hex");
};
const failure = (error, status = 400) => Object.assign(new Error(error), { status });
const json = (res, data, status=200) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {"content-type":"application/json; charset=utf-8","cache-control":"no-store"});
  res.end(JSON.stringify(data));
};

// A native Firefox profile owns its own login. Never import a file's cookies, read the
// browser's authentication data or reuse the disposable launcher directory.
export function makeLauncher({base=root, executable=firefox, start=spawn}={}) {
  const running = new Map();
  return async account => {
    const key = keyOf(account);
    if (running.has(key)) {
      const browser = running.get(key);
      if (process.platform === "win32" && Number.isInteger(browser.pid) && browser.pid>0) {
        const shell=path.join(process.env.SystemRoot || "C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
        const focus=spawn(shell,["-NoProfile","-NonInteractive","-Command",
          "(New-Object -ComObject WScript.Shell).AppActivate("+browser.pid+") | Out-Null"],{windowsHide:true,stdio:"ignore"});
        focus.on("error",()=>{});
        focus.unref();
      }
      return {mode:"running"};
    }
    await access(executable).catch(()=>{ throw failure("未找到随程序安装的德语 Firefox，请检查 Firefox-DE 文件夹。",503); });
    const dir=path.join(base,key);
    let first=false;
    for (const item of [base, dir]) {
      const made=await mkdir(item,{recursive:true,mode:0o700});
      const stat=await lstat(item);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw failure("账号窗口目录异常，已停止打开。",409);
      if(item===dir) first=!!made;
    }
    if (running.has(key)) return {mode:"running"};
    const child=start(executable,["--no-remote","--new-instance","--profile",dir,"--new-window",settings],
      {detached:true,stdio:"ignore",windowsHide:false});
    running.set(key,child);
    const forget=()=>{if(running.get(key)===child) running.delete(key);};
    child.once("exit",forget);
    child.once("error",forget);
    await new Promise((resolve,reject)=>{
      const failed=()=>reject(failure("无法启动账号窗口。若该窗口已在运行，请从任务栏切换。",503));
      child.once("error",failed);
      child.once("exit",failed);
      child.once("spawn",()=>{
        setTimeout(()=>{child.off("exit",failed);child.off("error",failed);resolve();},550);
      });
    });
    child.unref();
    return {mode:"dedicated",first};
  };
}

// A successfully synced Firefox tab can wait for one fixed "show account" action.
// No user-supplied URLs, executable names, window handles or profile paths.
export function accountWindows(list,{launch=makeLauncher(),port=18666,bridge=false}={}) {
  const waiting=new Map(), replies=new Map(), opening=new Set();
  function clearWaiting(key, entry) {
    clearTimeout(entry.timer);
    if (waiting.get(key)===entry) waiting.delete(key);
  }
  function waitForTab(key,res) {
    const old=waiting.get(key);
    if (old) {clearWaiting(key,old);json(old.res,{mode:"replaced"});}
    const entry={res};
    entry.timer=setTimeout(()=>{clearWaiting(key,entry);json(res,{mode:"wait"});},23000);
    waiting.set(key,entry);
    res.once("close",()=>clearWaiting(key,entry));
  }
  async function forward(key,entry) {
    clearWaiting(key,entry);
    const ticket=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        replies.delete(ticket);
        reject(failure("原 Firefox 窗口没有响应，请检查该窗口并重新同步次数。",504));
      },105000);
      replies.set(ticket,{key,finish(ok){
        clearTimeout(timer);
        replies.delete(ticket);
        if (ok) resolve({mode:"connected"});
        else reject(failure("原窗口登录已变化或未能核对邮箱。请在对应 Firefox 窗口重新同步次数。",409));
      }});
      json(entry.res,{mode:"show",ticket});
    });
  }
  return async (req,res)=>{
    try {
      const h=req.headers, origin=h.origin;
      if (![`http://127.0.0.1:${port}`,`http://localhost:${port}`].includes(origin) ||
          (bridge ? h.host!=="127.0.0.1:18668" : origin!=="http://"+h.host))
        throw failure("只能从本机工作台打开账号。",403);
      if (bridge) {
        res.setHeader("Access-Control-Allow-Origin",origin);
        res.setHeader("Vary","Origin");
        if(req.method==="OPTIONS"){
          res.writeHead(204,{"Access-Control-Allow-Methods":"POST","Access-Control-Allow-Headers":"Content-Type,X-Workbench-Action"});
          res.end();return;
        }
      }
      if (req.method!=="POST" || h["x-workbench-action"]!=="open-account-window" ||
          !/^application\/json(?:;|$)/i.test(h["content-type"]||"")) throw failure("请在账号列表中操作。",403);
      if (h["transfer-encoding"] || !Number(h["content-length"]) || Number(h["content-length"])>2048)
        throw failure("账号请求无效。",400);
      let text="";
      for await(const chunk of req) text+=chunk;
      let body;
      try { body=JSON.parse(text); } catch { throw failure("账号请求格式错误。"); }
      if (!body || typeof body.id!=="string" || !["open","wait","result","dedicated"].includes(body.action)
          || Object.keys(body).some(k=>!["action","id","ticket","ok","local"].includes(k))) throw failure("账号请求无效。");
      const account=(await list()).find(a=>a.id===body.id);
      if (!account) throw failure("账号已移除，请刷新列表。",410);
      const key=keyOf(account);
      if (body.action==="wait") return waitForTab(key,res);
      if (body.action==="result") {
        const entry=replies.get(body.ticket);
        if(!entry || entry.key!==key) throw failure("请求已结束。",409);
        entry.finish(body.ok===true);return json(res,{ok:true});
      }
      if (opening.has(key)) throw failure("该账号正在打开，请稍候。",409);
      opening.add(key);
      try {
        const entry=waiting.get(key);
        if (body.action==="open" && entry && !entry.res.destroyed) return json(res,await forward(key,entry));
        if (body.action==="open" && body.local===true) return json(res,{mode:"local"});
        return json(res,await launch(account));
      } finally { opening.delete(key); }
    } catch(e) {
      json(res,{error:e.status?e.message:"无法打开账号窗口，请检查浏览器和本机工作台。"},e.status || 503);
    }
  };
}
