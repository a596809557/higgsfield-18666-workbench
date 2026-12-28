const $ = (id) => document.getElementById(id);

export function createRouting({ api, jsonBody, refresh, modelLabel, openFirefox, syncFirefox }) {
  const account = $("taskAccount");
  const mode = $("taskMode");
  const hint = $("routeHint");
  let rows = [];
  let supported = [];
  let signature = "";

  function update() {
    const key = $("model").value;
    const selected = rows.find((a) => a.id === account.value);
    $("addTaskLabel").textContent = selected ? "添加到任务队列" : "添加并自动提交";
    $("taskModeLabel").hidden = !selected;
    if (!selected) {
      hint.textContent = "添加后自动提交，只分配给有该模型免费次数的空闲账号，不会自动改用积分。";
      return;
    }
    const firefox = selected.source === "firefox";
    const allow = supported.includes(key) && selected.status !== "invalid" && (!firefox || selected.officialId);
    mode.querySelector('[value="web"]').textContent = firefox ? "Firefox 官网确认" : "官网确认";
    mode.querySelector('[value="credits"]').disabled = !allow;
    if (!allow) mode.value = "web";
    const left = selected.freeGensMap?.[key];
    const remaining = Number.isSafeInteger(left) ? `网页剩余 ${left} 次` : selected.freeGensMap ? "官网未提供次数" : "网页次数待同步";
    hint.textContent = mode.value === "credits"
      ? `积分余额 ${selected.credits ?? "未知"} · 提交前显示价格并单独确认，不使用网页免费次数。`
      : firefox ? `${remaining} · 请在对应 Firefox 窗口核对素材和费用后生成。${selected.officialId ? "" : "积分生成需另行授权同一邮箱。"}`
      : `${remaining} · ${allow ? "" : "当前仅可在官网使用。"}请在官网核对素材、参数及费用后手动生成。`;
  }

  function render(state) {
    rows = state.accounts.filter((a) => ["firefox","official"].includes(a.source));
    supported = state.creditModels || [];
    const imported = state.accounts.some((a) => !["firefox","official"].includes(a.source));
    const key = JSON.stringify([rows.map(({ id, email }) => [id, email]), imported]);
    if (signature !== key) {
      signature = key;
      const previous = account.value;
      const options = rows.map(({ id, email, source }) => new Option((source === "firefox" ? "Firefox · " : "官方 · ") + email, id));
      if (imported || !rows.length) options.push(new Option("文件导入账号 · 自动分配", ""));
      account.replaceChildren(...options);
      if (previous && rows.some((a) => a.id === previous)) account.value = previous;
      else if (previous) mode.value = "web";
      $("taskRouting").hidden = !rows.length;
    }
    update();
  }

  function choose(task) {
    if (["web","credits","firefox"].includes(task.execution)) {
      const match = rows.find((a) => a.id === task.accountId) || rows.find((a) => a.email === task.accountEmail && a.source === (task.execution === "firefox" ? "firefox" : "official"));
      if (match) account.value = match.id;
      mode.value = match && task.execution === "credits" ? "credits" : "web";
    } else if ([...account.options].some((o) => o.value === "")) account.value = "";
    update();
  }

  function actions(task, canSubmit) {
    const done = task.status === "官网已完成";
    if (task.execution === "web" || task.execution === "firefox") {
      return `<button class="wide-action primary" data-submit="${task.id}" ${done ? "disabled" : ""}>${done ? "官网已完成" : task.execution === "firefox" ? "在 Firefox 打开" : "去官网确认"}</button>
        <button class="wide-action" data-copy-prompt="${task.id}">复制提示词</button>
        ${task.status === "等待官网确认" ? `<button class="wide-action" data-web-done="${task.id}">标记官网已完成</button>` : ""}`;
    }
    if (task.freeOnly) return `<button data-free-retry="${task.id}" ${["待提交","重试失败"].includes(task.status) && !task.taskId ? "" : "disabled"}>仅免费</button>
      <button data-poll="${task.id}" ${task.taskId ? "" : "disabled"}>轮询</button>`;
    const paid = task.execution === "credits";
    return `<button data-submit="${task.id}" ${canSubmit && !(paid && task.taskId) ? "" : "disabled"}>${paid ? "查价提交" : "提交"}</button>
      <button data-poll="${task.id}" ${task.taskId ? "" : "disabled"}>轮询</button>`;
  }

  async function submit(task) {
    if (task.execution === "firefox") {
      if (!rows.some(a=>a.id===task.accountId && a.email===task.accountEmail)) throw new Error("Firefox 账号已移除，请重新选择账号。");
      return openFirefox(task);
    }
    const url = `/api/tasks/${task.id}`;
    let request = { method: "POST" };
    if (task.execution === "credits") {
      const mediaCount = task.images.length + task.videos.length + task.audios.length;
      if (mediaCount && !confirm(`估价需要将本任务选中的 ${mediaCount} 个素材上传至 Higgsfield 账号 ${task.accountEmail}。继续估价？`)) return;
      const quote = await api(url + "/quote", jsonBody({}));
      if (quote.balance == null || quote.balance < quote.credits) {
        throw new Error(`本次预计需要 ${quote.credits} 积分，当前余额 ${quote.balance ?? "未知"}。未提交生成。`);
      }
      const yes = confirm(`确认使用 ${task.accountEmail} 生成一次 ${modelLabel(task.model)}？\n预计消耗 ${quote.credits} 积分，当前余额 ${quote.balance} 积分。\n本次不使用网页免费次数。价格变化时程序会停止提交。`);
      if (!yes) return;
      request = jsonBody({ token: quote.token });
    }
    await api(url + "/submit", request);
    await refresh();
  }

  function bind(tasks) {
    for (const button of document.querySelectorAll("[data-submit],[data-copy-prompt],[data-web-done]")) {
      button.onclick = async () => {
        const id = button.dataset.submit || button.dataset.copyPrompt || button.dataset.webDone;
        const task = tasks.find((t) => t.id === id);
        if (!task) return;
        button.disabled = true;
        const label = button.textContent;
        try {
          if (button.dataset.copyPrompt) {
            await navigator.clipboard.writeText(task.prompt);
            button.textContent = "已复制";
            setTimeout(() => { button.textContent = label; }, 1600);
          } else if (button.dataset.webDone) {
            if (!confirm("已在官网完成此任务？确认后会标记完成并重新同步次数。")) return;
            await api(`/api/tasks/${id}/web-done`, jsonBody({}));
            await refresh();
            if (task.execution === "firefox") {
              const selected = rows.find(a=>a.id===task.accountId);
              if (selected) await syncFirefox(selected);
            }
          } else {
            button.textContent = task.execution === "credits" ? "估价中…" : "打开中…";
            await submit(task);
          }
        } catch (error) { alert(error.message || error); }
        finally {
          button.disabled = false;
          if (!button.dataset.copyPrompt) button.textContent = label;
        }
      };
    }
  }

  account.onchange = () => { mode.value = "web"; update(); };
  mode.onchange = update;
  $("model").addEventListener("change", update);
  function selectFirefox(id) {
    if (rows.some(a => a.id === id && a.source === "firefox")) {
      account.value = id;
      mode.value = "web";
      update();
    }
  }
  function selection() {
    const selected = rows.find(a => a.id === account.value);
    if (selected?.source === "firefox") {
      if (mode.value === "credits") {
        if (!selected.officialId) throw new Error("请先授权同一邮箱使用积分。");
        return {execution:"credits",accountId:selected.officialId};
      }
      return {execution:"firefox",accountId:selected.id};
    }
    return {execution:account.value ? mode.value : "import",accountId:account.value};
  }
  return {render,actions,bind,choose,selection,selectFirefox};
}
