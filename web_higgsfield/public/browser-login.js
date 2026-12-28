const $ = (id) => document.getElementById(id);

export function createBrowserLogin({ api, refresh, onConnected }) {
  const open = $("browserLogin");
  const dialog = $("browserLoginDialog");
  const status = $("browserLoginStatus");
  const cancel = $("browserLoginCancel");
  const close = $("browserLoginClose");
  let phase = "idle";
  let busy = false;
  let signature = "";
  let closeTimer;
  const active = value => ["opening", "waiting", "capturing", "importing", "canceling"].includes(value);

  function render(next = { phase: "idle", message: "" }) {
    const key = JSON.stringify(next);
    if (key === signature) return;
    const previous = phase;
    signature = key;
    phase = next.phase || "idle";
    const running = active(phase);
    open.querySelector("span").textContent = running ? "等待浏览器登录…" : "登录自己的账号";
    open.setAttribute("aria-busy", String(running));
    status.textContent = next.message || (running ? "请在弹出的独立浏览器窗口完成登录。" : "点击后将打开独立登录窗口。");
    status.classList.toggle("account-error", phase === "error");
    cancel.hidden = !running;
    close.textContent = phase === "error" ? "关闭" : "完成";
    if (phase === "connected" && previous !== "connected") {
      onConnected();
      const update = $("loginUpdate");
      update.textContent = next.message || "账号已自动导入。";
      update.hidden = false;
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (dialog.open) dialog.close();
        update.hidden = true;
      }, 3500);
    }
  }

  async function request(action) {
    if (busy) return;
    busy = true;
    cancel.disabled = close.disabled = true;
    try {
      const response = await api(`/api/browser-import/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Action": "browser-login-import" },
        body: "{}",
      });
      render(response);
      await refresh();
    } catch (error) {
      status.textContent = error.message;
      status.classList.add("account-error");
    } finally {
      busy = false;
      cancel.disabled = close.disabled = false;
    }
  }

  open.onclick = () => {
    if (!dialog.open) dialog.showModal();
    if (!active(phase)) void request("start");
  };
  cancel.onclick = async () => {
    await request("cancel");
    if (dialog.open) dialog.close();
  };
  close.onclick = () => {
    if (!active(phase)) dialog.close();
  };
  dialog.oncancel = event => {
    if (active(phase)) {
      event.preventDefault();
      cancel.click();
    }
  };

  return { render };
}
