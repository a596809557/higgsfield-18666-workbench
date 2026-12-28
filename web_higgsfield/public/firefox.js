import { accountOpener } from "./account-window.js";
const $ = id => document.getElementById(id);
function ask(action, payload = {}, timeout = 110000) {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function done() { clearTimeout(timer); window.removeEventListener("message", receive); }
    function receive(event) {
      const m = event.data;
      if (event.source !== window || event.origin !== location.origin || m?.source !== "hf-firefox-result" || m.id !== id) return;
      done();
      if (m.ok) resolve(m);
      else reject(new Error(m.error || "连接器未返回可用信息。"));
    }
    const timer = setTimeout(() => {
      done();
      reject(new Error(action === "ping" ? "此窗口尚未加载连接器。" : "未收到 Firefox 回复，请核对已打开的官网页面。"));
    },timeout);
    window.addEventListener("message", receive);
    window.postMessage({source:"hf-dashboard",id,action,...payload}, location.origin);
  });
}

export function createFirefox({api,jsonBody,refresh,reveal,select}) {
  const windows=accountOpener(ask);
  const dialog=$("firefoxDialog"), problem=$("ffProblem"), syncButton=$("ffSync");
  let busy=false, path="", quick=false, probe=0;
  let launch=null, sending=false;
  function renderLaunch() {
    const button=$("ffLaunch"), box=$("ffLaunchStatus");
    button.disabled=!!launch?.launching;
    button.textContent=button.disabled?"连接中…":"一键连接新窗口";
    box.hidden=button.hidden || !launch;
    box.textContent=launch?.message || "";
    box.style.color=launch?.stage==="failed"?"var(--warning)":launch?.launching?"var(--text)":"";
  }
  function notify(message, error=false) {
    const box=$("firefoxNotice");
    box.textContent=message;
    box.classList.toggle("error",error);
    box.hidden=!message;
    if(dialog.open) {problem.textContent=message; problem.hidden=!message||!error;}
  }
  async function detect() {
    const attempt=++probe;
    const connected = await ask("ping",{},850).then(m=>m.version===1,()=>false);
    if (attempt !== probe) return false;
    $("ffBadge").textContent=connected?"已连接":"待连接";
    $("ffBadge").classList.toggle("ready",connected);
    $("ffIntro").textContent=connected
      ? "在这个窗口登录 Higgsfield 后，回到这里点击导入。"
      : quick ? "一键打开独立的德语 Firefox，自动加载连接器和导入页。"
      : "新窗口：双击「一键连接18666.cmd」，自动加载连接器和导入页。";
    $("ffSteps").hidden=connected;
    $("ffScope").hidden=!connected;
    $("ffLaunch").hidden=connected || !quick;
    $("ffShortcut").hidden=connected || quick || !$("ffCommand").textContent;
    renderLaunch();
    $("ffDetect").hidden=connected;
    syncButton.hidden=!connected;
    return connected;
  }
  function show() {
    problem.hidden=true;
    $("ffManifest").textContent=path;
    $("ffCommand").textContent=path.replace(/[\\/]18666[\\/]manifest\.json$/i, match=>match[0]+"一键连接18666.cmd");
    if ($("ffCommand").textContent===path) $("ffCommand").textContent="";
    $("ffManual").open=false;
    $("ffLaunchStatus").hidden=true;
    $("ffSteps").hidden=$("ffScope").hidden=$("ffLaunch").hidden=$("ffDetect").hidden=syncButton.hidden=true;
    $("ffBadge").classList.remove("ready");
    $("ffBadge").textContent="检测中";
    $("ffIntro").textContent="正在检测当前窗口的连接器…";
    if(!dialog.open)dialog.showModal();
    return detect();
  }
  function setBusy(value) {
    busy=value;
    for (const key of ["ffSync","ffDetect","connectFirefox"]) {
      const button=$(key);
      if(button) button.disabled=value;
    }
    syncButton.textContent=value?"正在核对官网…":"读取并导入当前账号";
  }
  async function persist(result,id) {
    return api("/api/firefox/sync",jsonBody({id,email:result.email,freeGensMap:result.freeGensMap}));
  }
  async function sync(account) {
    if (busy) return;
    setBusy(true);
    try {
      if(!await detect()) { await show(); return; }
      notify("正在核对 Firefox 官网邮箱和模型次数…");
      const result=await ask("sync",{email:account?.email || ""});
      if (account && account.email !== result.email) throw new Error("官网邮箱不一致，未更新。");
      const saved=await persist(result,account?.id);
      void windows.pair(saved.id,result.email);
      if(dialog.open) dialog.close();
      if(!account) reveal();
      await refresh();
      if(!account)select(saved.id);
      notify("已同步 " + result.email + " 的 " + saved.count + " 个模型。保留此标签页，即可从账号列表打开这个 Firefox 窗口。");
    } catch(e) {notify(e.message,true);}
    finally {setBusy(false);}
  }
  async function openTask(task) {
    if (busy) throw new Error("正在核对 Firefox 账号，请稍候。");
    setBusy(true);
    try {
      if(!await detect()) { await show(); return; }
      notify("正在核对账号并打开视频编辑器…");
      const result=await ask("open",{email:task.accountEmail,model:task.model,prompt:task.prompt});
      if(!result.opened || result.email!==task.accountEmail) throw new Error("Firefox 的登录账号发生了变化。");
      await api("/api/tasks/"+task.id+"/submit",jsonBody({opened:true,email:result.email}));
      if(result.freeGensMap) await persist(result,task.accountId);
      await refresh();
      notify((result.filled?"已填入提示词。":"请点击队列的「复制提示词」并粘贴。")+"请在官网核对模型、时长、素材和费用后确认生成。");
    } catch(e) {notify(e.message,true);throw e;}
    finally {setBusy(false);}
  }
  $("ffLaunch").onclick=async event=>{
    if (!quick || !event.isTrusted || window.top!==window || busy || sending || launch?.launching) return;
    sending=true;
    launch={launching:true,message:"正在联系本机启动器…"};
    renderLaunch();
    problem.hidden=true;
    try {
      const options=jsonBody({});
      options.headers["X-HF-Launch"]="new-firefox-18666";
      options.signal=AbortSignal.timeout(10000);
      const result=await api("/api/firefox/quick-connect",options);
      if(!result.stage) throw new Error("启动器没有返回进度，请重启账号助手后刷新。");
      launch=result;
    } catch(e) {
      launch=null;
      problem.textContent=e.message;
      problem.hidden=false;
    } finally {
      sending=false;
      renderLaunch();
    }
  };
  if($("connectFirefox")) $("connectFirefox").onclick=show;
  $("ffClose").onclick=()=>dialog.close();
  $("ffDetect").onclick=()=>{problem.hidden=true;void detect();};
  window.addEventListener("focus",()=>{if(dialog.open&&!busy&&!$("ffSteps").hidden) void detect();});
  syncButton.onclick=()=>sync();
  for(const button of dialog.querySelectorAll("[data-copy]")){
    button.onclick=async()=>{
      const original=button.textContent;
      try {
        await navigator.clipboard.writeText($(button.dataset.copy).textContent);
        button.textContent="已复制";setTimeout(()=>button.textContent=original,1300);
      } catch {notify("复制失败，请选中对应文字手动复制。",true);}
    };
  }
  let first=true;
  return {sync,openTask,openAccount:windows.openAccount,render(state) {
    windows.configure(state);
    path=state.firefoxManifest || "";
    quick=state.firefoxQuickConnect === true && window.top===window;
    if (!sending && quick && (!launch || !state.firefoxLaunch || state.firefoxLaunch.startedAt>=launch.startedAt)) {
      launch=state.firefoxLaunch || null;
      renderLaunch();
    }
    if (first && path) {
      first=false;
      if(new URLSearchParams(location.search).get("firefox")==="1") void show();
    }
  }};
}
