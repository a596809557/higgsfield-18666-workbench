const $ = id => document.getElementById(id);
let legacy = false;

async function request(input, signal) {
  const options = {method:"POST", headers:{"Content-Type":"application/json","X-Workbench-Action":"open-account-window"},
    credentials:"omit", redirect:"error", body:JSON.stringify(input), signal};
  let response;
  try {
    // Until the next restart, older workbenches can load the new UI without
    // interrupting jobs. The temporary local companion exits with the old server.
    if (legacy && location.port==="18666") {
      response=await fetch("http://127.0.0.1:18668/api/account-window",options);
    } else response=await fetch("/api/account-window", options);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("账号窗口服务未连接。请等当前任务结束后重启工作台。");
  }
  const result=await response.json();
  if(!response.ok) throw new Error(result.error || "未能打开账号。");
  return result;
}

export function accountOpener(ask) {
  let listener, latest=0;
  const pending=new Set();
  function show(text, error=false, fallback=null) {
    const notice=$("accountWindowNotice");
    notice.hidden=false;
    notice.classList.toggle("is-error",error);
    $("accountWindowText").textContent=text;
    const extra=$("openDedicated");
    extra.hidden=!fallback;
    extra.onclick=fallback ? ()=>openAccount(fallback,true) : null;
  }
  // Use the installed connector's email check. A blank prompt never changes
  // the editor. No task is created, submitted or marked as completed here.
  async function reveal(email) {
    const result=await ask("open",{email,model:"kling_4_5_preview",prompt:""});
    if(!result.opened || result.email!==email) throw new Error("当前 Firefox 与所选账号不一致，未打开。");
  }
  async function pair(id,email) {
    listener?.abort();
    const owner=new AbortController();
    listener=owner;
    const signal=owner.signal;
    while(!signal.aborted) {
      try {
        const next=await request({action:"wait",id},signal);
        if(next.mode==="replaced") return;
        if(next.mode==="wait") continue;
        if(next.mode!=="show" || !next.ticket) return;
        let ok=false;
        try { await reveal(email);ok=true; }
        catch(e) { show(e.message,true); }
        await request({action:"result",id,ticket:next.ticket,ok},signal);
        if(!ok) return;
      } catch { return; }
    }
  }
  window.addEventListener("pagehide",()=>listener?.abort());
  async function openAccount(account,dedicated=false) {
    if(pending.has(account.id)) return;
    const seq=++latest;
    const email=account.email || "";
    const label=email || account.name || "所选账号";
    const display=(...args)=>{ if(seq===latest) show(...args); };
    pending.add(account.id);
    display("正在打开 "+label+" …");
    try {
      const local=!dedicated && !!email && await ask("ping",{},450).then(r=>r.version===1,()=>false);
      const result=await request({id:account.id,action:dedicated?"dedicated":"open",local},AbortSignal.timeout(115000));
      if(result.mode==="local") {
        await reveal(email);
        void pair(account.id,email);
      }
      if(result.mode==="connected" || result.mode==="local") {
        display("已核对 "+label+"，官网已在对应的 Firefox 窗口打开。");
      } else if(result.mode==="running") {
        display(label+" 的独立 Firefox 窗口已打开。若未切换，请从任务栏选择该窗口。");
      } else if(result.mode==="dedicated") {
        display("已启动 "+label+" 的独立 Firefox 窗口。"+(result.first?"首次使用请在官网登录此邮箱。":"请核对官网邮箱，若登录已过期，请重新登录。")+"下次会复用此窗口的浏览器配置。");
      } else throw new Error("窗口没有返回有效结果，请稍后再试。");
    } catch(e) {
      display(e.message||"打开账号失败，请重试。",true,dedicated?null:account);
    } finally { pending.delete(account.id); }
  }
  return {pair,openAccount,configure(state){legacy=state.accountWindows!==true;}};
}
