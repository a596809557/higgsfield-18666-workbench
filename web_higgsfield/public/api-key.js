const $ = id => document.getElementById(id);

export function createKeyPage(api) {
  const secret = $("keyValue");
  const generate = $("keyGenerate");
  const revoke = $("keyRevoke");
  const retry = $("keyRestart");
  const feedback = $("keyFeedback");
  const error = $("keyError");
  const badge = $("keyBadge");
  const endpoint = $("keyEndpoint");
  let record = null, busy = false, visible = false, revision = 0;

  function message(node, text = "") {
    node.textContent = text;
    node.hidden = !text;
  }
  function reveal(show) {
    secret.type = show ? "text" : "password";
    $("keyReveal").textContent = show ? "隐藏" : "显示";
    $("keyReveal").setAttribute("aria-pressed", String(show));
  }
  function clearSecret() {
    secret.value = "";
    reveal(false);
    $("keyOnce").hidden = true;
  }

  function render(next) {
    if (record?.version !== next.version) {
      clearSecret();
      message(feedback);
    }
    record = next;
    badge.textContent = next.online ? "服务运行中" : next.problem ? "服务未启动" : "未启用";
    badge.dataset.state = next.online ? "ok" : next.problem ? "error" : "off";
    endpoint.textContent = next.baseUrl || "—";
    $("keyCopyUrl").disabled = !next.baseUrl;
    $("keyMask").textContent = next.enabled ? "hf-local-••••••••" + next.suffix : "尚未生成密钥";
    message($("keyDate"), next.createdAt ? "生成于 " + new Date(next.createdAt).toLocaleString("zh-CN", { hour12: false }) : "");
    generate.textContent = next.enabled ? "重新生成" : "生成密钥";
    generate.disabled = busy || next.unavailable;
    revoke.hidden = !next.enabled;
    revoke.disabled = busy;
    retry.hidden = !next.enabled || next.online;
    retry.disabled = busy;
    message(error, next.problem);
  }
  async function refresh() {
    if (!visible || busy) return;
    const ticket = ++revision;
    try {
      const result = await api("/api/local-key", { cache: "no-store" });
      if (ticket === revision && visible) render(result);
    } catch (e) {
      if (ticket !== revision || !visible) return;
      message(error, e.message);
      badge.textContent = "读取失败";
      badge.dataset.state = "error";
      generate.disabled = revoke.disabled = true;
      retry.hidden = false;
      retry.disabled = false;
    }
  }
  async function change(action) {
    if (busy || !record) return;
    if (action === "rotate" && !confirm("重新生成后，旧密钥立即失效。需要在所有客户端换用新密钥，确定继续？")) return;
    if (action === "revoke" && !confirm("撤销后，旧密钥立即失效，兼容服务将停止。已创建的工作台任务会保留。确定撤销？")) return;
    const ticket = ++revision;
    busy = true;
    generate.disabled = revoke.disabled = retry.disabled = true;
    message(feedback);
    message(error);
    try {
      const { key, ...next } = await api("/api/local-key", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Workbench-Action": "manage-local-key" },
        body: JSON.stringify({ action, version: record.version }),
      });
      if (ticket !== revision || !visible) return;
      busy = false;
      render(next);
      if (key) {
        secret.value = key;
        $("keyOnce").hidden = false;
        $("keyCopy").focus();
      } else message(feedback, action === "revoke" ? "密钥已撤销，兼容服务已停止。" : "兼容服务已启动。");
    } catch (e) {
      if (ticket !== revision || !visible) return;
      busy = false;
      await refresh();
      if (visible) message(error, e.message);
    } finally {
      busy = false;
      if (visible && ticket !== revision && generate.disabled && !record?.unavailable) void refresh();
    }
  }
  async function copy(text, source, label) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      message(feedback, label + "已复制。");
    } catch {
      if (source === secret) { reveal(true); secret.select(); }
      else {
        const range = document.createRange();
        range.selectNodeContents(source);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      }
      message(feedback, "浏览器未允许自动复制，已选中内容，请按 Ctrl+C。");
    }
  }

  generate.onclick = () => change(record?.enabled ? "rotate" : "create");
  revoke.onclick = () => change("revoke");
  retry.onclick = () => record?.enabled && !generate.disabled ? change("start") : refresh();
  $("keyReveal").onclick = () => reveal(secret.type === "password");
  $("keyCopy").onclick = () => copy(secret.value, secret, "密钥");
  $("keyCopyUrl").onclick = () => copy(record?.baseUrl, endpoint, "地址");
  $("keyDismiss").onclick = () => {
    clearSecret();
    message(feedback, "完整密钥已从页面清除。");
    generate.focus();
  };
  window.addEventListener("pagehide", () => { ++revision; clearSecret(); });
  window.addEventListener("focus", refresh);
  window.addEventListener("pageshow", refresh);
  return { show(active) {
    visible = active;
    ++revision;
    clearSecret();
    message(feedback);
    if (active) void refresh();
  } };
}
