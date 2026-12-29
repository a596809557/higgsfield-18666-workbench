export function initUpdater() {
  const button = document.getElementById("updateButton");
  const message = document.getElementById("updateMessage");
  if (!button || !message) return;
  const say = (text, error = false) => {
    message.hidden = false;
    message.textContent = text;
    message.dataset.error = String(error);
    button.title = text;
  };
  const request = async (endpoint, options) => {
    const response = await fetch(endpoint, { cache: "no-store", ...options });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  };
  button.addEventListener("click", async () => {
    if (button.dataset.refresh === "true") {
      if (window.confirm("刷新页面会丢失尚未保存的输入。确定刷新吗？")) location.reload();
      return;
    }
    button.disabled = true;
    try {
      say("正在检查 GitHub 最新版本…");
      const check = await request("/api/update/check");
      if (check.busy) throw new Error("任务正在运行，请等任务结束后更新");
      if (!check.updateAvailable) {
        say(`已是最新版本 ${check.latest.slice(0, 7)}`);
        return;
      }
      const confirmed = window.confirm(
        `检测到 GitHub 新版本 ${check.latest.slice(0, 7)}。\n更新会保留账号、任务和素材，但需要重启本机服务。确定更新吗？`,
      );
      if (!confirmed) { say("已取消更新"); return; }
      say("正在下载、验证并安装，页面暂时不要关闭…");
      const result = await request("/api/update/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Action": "install-update" },
        body: "{}",
      });
      if (!result.restart) {
        say(`代码已是最新，版本 ${result.sha.slice(0, 7)}`);
        return;
      }
      say(`已安装 ${result.sha.slice(0, 7)}，服务正在重启。当前输入不会自动刷新。`);
      button.textContent = "刷新页面";
      button.dataset.refresh = "true";
    } catch (error) {
      say(error.message || "更新失败", true);
    } finally { button.disabled = false; }
  });
}
