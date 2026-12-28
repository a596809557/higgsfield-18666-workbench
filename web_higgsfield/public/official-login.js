const $ = (id) => document.getElementById(id);

export function createOfficialLogin({ api, jsonBody, refresh, onConnected }) {
  const dialog = $("loginDialog");
  const open = $("officialLogin");
  const proceed = $("startLogin");
  const cancel = $("cancelLogin");
  const problem = $("loginProblem");
  const workspaces = $("officialWorkspace");
  const update = $("loginUpdate");
  let phase = "idle";
  let busy = false;
  let seen = "";
  let timer;
  let firefoxAccount = null;

  const instructions = {
    idle: "继续后，系统默认浏览器会打开 Higgsfield 官方授权页。请核对账号并点击允许，完成后这里会自动更新。",
    waiting: "请在系统默认浏览器完成登录并允许 Higgsfield CLI 访问。授权后可直接返回这里，等待时间最长为 5 分钟。",
    syncing: "已收到授权，正在读取账号和积分…",
    workspace: "此账号有多个工作区。请选择要查看积分的工作区，稍后可重新登录更换。",
    error: "登录未完成。可以重新发起官网授权，已有账号不受影响。",
  };
  const active = () => ["waiting", "syncing", "workspace"].includes(phase);

  function render(next = { phase: "idle" }) {
    const key = JSON.stringify(next);
    if (seen === key) return;
    const wasActive = active();
    seen = key;
    phase = next.phase;
    const success = phase === "connected";
    const text = phase === "workspace" ? "选择工作区" : active() ? "授权中…" : "授权积分账号";
    if (open) open.querySelector("span").textContent = text;
    $("loginTitle").textContent = phase === "workspace" ? "选择工作区" : active() ? "等待官网授权" : "授权积分账号";
    $("loginDescription").textContent = (firefoxAccount ? "请授权 " + firefoxAccount.email + "。其他邮箱不会关联。" : "") + (instructions[phase] || instructions.idle);
    $("loginWorkspaces").hidden = phase !== "workspace";
    workspaces.replaceChildren(...(next.choices || []).map((name, index) => new Option(name, index)));
    problem.textContent = next.message || "";
    problem.hidden = phase !== "error";
    proceed.hidden = phase === "waiting" || phase === "syncing";
    proceed.textContent = phase === "workspace" ? "确认工作区" : phase === "error" ? "重新登录" : "前往官网授权";
    cancel.textContent = active() ? "取消登录" : "取消";
    clearTimeout(timer);
    update.hidden = true;
    if (success && wasActive) {
      dialog.close();
      onConnected();
      update.textContent = `已关联 ${next.email}。`;
      update.hidden = false;
      timer = setTimeout(() => { update.hidden = true; }, 5000);
    }
    if (active() && !dialog.open) {
      update.textContent = "有一项登录正在进行，点击上方登录按钮可查看进度。";
      update.hidden = false;
    }
    if (phase === "error" && !dialog.open) {
      update.textContent = next.message;
      update.hidden = false;
    }
  }

  async function request(action, data) {
    if (busy) return;
    busy = true;
    proceed.disabled = cancel.disabled = true;
    try {
      const response = await api(`/api/official/${action}`, jsonBody(data || {}));
      if (!response.phase) throw new Error("请重启本地服务后再登录。");
      render(response);
      if (action === "cancel") dialog.close();
      await refresh();
    } catch (error) {
      problem.textContent = error.message;
      problem.hidden = false;
    } finally {
      busy = false;
      proceed.disabled = cancel.disabled = false;
    }
  }

  if (open) {
    open.onclick = () => {
      if (!active()) { firefoxAccount = null; seen = ""; }
      if (!seen) render();
      if (!active() && phase !== "error") problem.hidden = true;
      update.hidden = true;
      dialog.showModal();
    };
  }
  proceed.onclick = () => phase === "workspace"
    ? request("workspace", { index: Number(workspaces.value) })
    : request("login",firefoxAccount ? {firefoxId:firefoxAccount.id} : {});
  cancel.onclick = () => {
    if (active()) return request("cancel");
    dialog.close();
    if (phase === "error") void request("cancel");
  };
  dialog.oncancel = (event) => {
    event.preventDefault();
    if (!busy) cancel.click();
  };
  function forFirefox(account) {
    if (!active()) {
      firefoxAccount = account;
      seen = "";
      render();
    }
    dialog.showModal();
  }
  return { render, forFirefox };
}
