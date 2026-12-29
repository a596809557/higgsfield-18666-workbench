import { downloadAccountBackups } from "./account-export.js";
import { accountHealthSummary, isUnavailableAccount } from "./account-health.js";

const $ = (id) => document.getElementById(id);
const pageSizes = [5, 10, 20, 50];
const pageSizeKey = "hf.accounts.pageSize";

function addedTime(value) {
  if (!value) return 0;
  const timestamp = Number(value) || Date.parse(value);
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
}

// The server groups by account source, so sort a copy of all matches before slicing.
// Never reorder the underlying account pool used by scheduling and quota summaries.
export function matchingAccounts(accounts, query = "") {
  const term = query.trim().toLowerCase();
  return accounts.map((account,index) => ({account,index,time:addedTime(account.addedAt)}))
    .filter(({account}) => !term || [account.email,account.name].some(v=>String(v || "").toLowerCase().includes(term)))
    .sort((a,b) => b.time-a.time || b.index-a.index)
    .map(({account})=>account);
}

export function accountPage(accounts, query, requestedPage, pageSize) {
  const size = pageSizes.includes(pageSize) ? pageSize : 10;
  const matches = matchingAccounts(accounts,query);
  const total = matches.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.max(1,Math.min(pages,Math.trunc(requestedPage) || 1));
  const start = (page - 1) * size;
  return {page, pages, total, first:total ? start+1 : 0, last:Math.min(start+size,total),
    rows:matches.slice(start,start+size)};
}

export function pageNumbers(current, pages) {
  if (pages <= 7) return Array.from({length:pages},(_,i)=>i+1);
  if (current <= 4) return [1,2,3,4,5,null,pages];
  if (current >= pages-3) return [1,null,pages-4,pages-3,pages-2,pages-1,pages];
  return [1,null,current-1,current,current+1,null,pages];
}

function pagerMarkup(page,pages) {
  const step = (target,label,icon) => `<button type="button" data-page="${target}" aria-label="${label}" title="${label}" aria-controls="accountList" ${target<1 || target>pages ? "disabled" : ""}><svg class="account-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="${icon}"/></svg></button>`;
  const numbers = pageNumbers(page,pages).map(n => n === null ? '<span aria-hidden="true">…</span>' :
    `<button type="button" data-page="${n}" aria-controls="accountList" aria-label="第 ${n} 页" ${n===page?'aria-current="page"':""}>${n}</button>`);
  return step(page-1,"上一页","M12 5l-5 5 5 5") + numbers.join("") + step(page+1,"下一页","M8 5l5 5-5 5");
}
const extraModelLabels = new Map([
  ["muse_image_2_0", "Muse 2.0 图片"],
  ["nano_banana_3", "Nano Banana 3"],
  ["hf_mult_motion_control", "多主体动作控制"],
  ["animation_studio_video", "动画工作室视频"],
  ["ai_influencer_motion_control", "AI 网红动作控制"],
  ["ai_influencer_replace_object", "AI 网红物体替换"],
]);

function formatTime(value) {
  if (!value) return "未知";
  // Older versions stored a localized wall-clock time instead of ISO.
  const legacy = String(value).match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const date = legacy
    ? new Date(+legacy[1], +legacy[2] - 1, +legacy[3], +legacy[4], +legacy[5], +(legacy[6] || 0))
    : new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function quotaSource(account) {
  if (account.source === "firefox") return "Firefox 同步于 " + formatTime(account.freeCheckedAt);
  if (account.source === "official") return account.freeCheckedAt ? `网页同步于 ${formatTime(account.freeCheckedAt)}` : "网页次数待同步";
  if (account.freeCheckedAt === "导入预置") return "额度来自导入文件";
  if (account.freeCheckedAt) return `额度更新于 ${formatTime(account.freeCheckedAt)}`;
  if (account.checking && !account.freeGensMap) return "正在查询额度…";
  if ((account.lastError || account.quotaError) && !account.freeGensMap) return "暂无额度记录";
  return account.freeGensMap ? "已保存的额度" : "尚未查询额度";
}

function accountStatus(account) {
  if (account.source === "firefox") return ["已同步", "ok"];
  if (isUnavailableAccount(account)) return ["账号异常", "invalid"];
  if (account.status === "invalid") return ["授权失效", "invalid"];
  if (account.checking) return ["查询中", "checking"];
  if (account.busyUntil) return ["冷却至 "+new Date(account.busyUntil).toLocaleTimeString("zh-CN",{hour12:false}),"checking"];
  if (account.lastError) return ["查询失败", "invalid"];
  if (account.quotaError) return ["额度未更新", "invalid"];
  if (account.busy) return ["使用中", "checking"];
  if (account.status === "ok") return ["正常", "ok"];
  return ["待验证", "pending"];
}

function balance(value, unit = "") {
  return Number.isFinite(value) ? `${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}${unit}` : "—";
}

export function quotaValue(account, key) {
  const value = account.freeGensMap?.[key];
  if (Number.isSafeInteger(value) && value >= 0) {
    return `<dd class="${value ? "available" : "depleted"}">${value}<small>次</small></dd>`;
  }
  if (key === "magi_2_5" && account.freeGensMap)
    return `<dd class="depleted">0<small>次</small></dd>`;
  if (account.source === "official" && !account.freeGensMap) return `<dd class="unreported">${account.webSyncing ? "同步中" : "待同步"}</dd>`;
  let label = "待查询";
  if (account.freeGensMap) label = "未提供";
  else if (account.checking) label = "查询中";
  else if (account.lastError || account.quotaError || account.status === "invalid") label = "未知";
  return `<dd class="unreported">${label}</dd>`;
}

export function accountMarkup(account, models, escape, expanded) {
  const official = account.source === "official";
  const firefox = account.source === "firefox";
  const importAccount = !official && !firefox;
  const [status, tone] = accountStatus(account);
  const identity = account.email || account.name || "未识别邮箱";
  const plan = account.plan?.toLowerCase() === "free" ? "免费版" : account.plan || "套餐未知";
  const id = escape(account.id);
  const extra = Object.keys(account.freeGensMap || {}).filter((key) => !Object.hasOwn(models, key)).sort();
  const modelCell = (key, label) => `<div title="${escape(key)}"><dt>${escape(label)}</dt>${quotaValue(account, key)}</div>`;
  const error = official ? (account.status === "invalid" ? "授权已失效，请点击「授权积分账号」重新授权。" : account.lastError) :
    isUnavailableAccount(account) ? "账号查询或登录失败，已暂停调度；可刷新重试或清除。" :
    account.status === "invalid" ? "登录已失效，请重新导入账号" :
    account.lastError ? "账号信息刷新失败，请稍后重试" : account.quotaError;
  const source = account.name ? `<span class="account-file">文件　${escape(account.name)}</span>` : "";
  const busy = (account.activeModels || []).map((key) => models[key]?.label || key).join("、");
  const more = extra.length ? `其他模型（${extra.length}）` : "账号详情";
  return `<article class="account-card" data-account="${id}" aria-busy="${Boolean(account.checking)}">
    <header class="account-head">
      <span class="account-avatar" aria-hidden="true">${escape(Array.from(identity)[0].toUpperCase())}</span>
      <div class="account-identity">
        <div class="account-name"><h3>${escape(identity)}</h3><span class="account-status ${tone}">${status}</span></div>
        <div class="account-meta">
          <span class="account-method">${firefox ? "Firefox 网页" : official ? "官方授权" : "文件导入"}</span>
          ${firefox && !account.officialId ? "<span>仅网页权益</span>" : `<span>${escape(plan)}</span><span>积分 <b>${balance(account.credits)}</b></span>`}
          ${official && account.workspace ? `<span>${escape(account.workspace)}</span>` : ""}
          ${busy ? `<span>正在使用 ${escape(busy)}</span>` : ""}
          ${account.blockedModels?.length ? `<span class="account-error">已暂停分配 ${escape(account.blockedModels.map(k=>models[k]?.label || k).join("、"))}，请刷新额度</span>` : ""}
        </div>
      </div>
      <span class="account-updated">${quotaSource(account)}</span>
      <div class="account-actions">
        <button type="button" data-action="open-account" aria-label="打开账号 ${escape(identity)}" title="优先在已连接的 Firefox 中打开，否则使用此账号的独立窗口">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3H3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3M9 2h5v5m0-5L7 9"/></svg>打开账号
        </button>
        ${firefox ? `<button data-action="firefox-sync" class="sync-web">同步次数</button>${account.officialId ? "" : '<button data-action="firefox-auth">授权积分生成</button>'}` : ""}
        ${official ? `<button data-action="web" class="sync-web">${account.webSyncing ? "取消同步" : "同步网页次数"}</button>` : ""}
        ${firefox ? "" : `<button data-action="refresh" aria-label="刷新 ${escape(identity)} 的额度" ${account.checking || account.status === "invalid" ? "disabled" : ""}>刷新</button>`}
        ${importAccount && account.backupAvailable!==false ? `<button type="button" data-action="export" aria-label="导出 ${escape(identity)} 的账号备份" title="导出可重新导入的账号 JSON">导出账号</button>` : ""}
        <button data-action="delete" class="quiet-danger" aria-label="${official ? "解除关联" : "删除"} ${escape(identity)}">${official ? "解除关联" : "删除"}</button>
      </div>
    </header>
    ${error && !account.checking ? `<div class="account-error">${escape(error)}${account.freeGensMap ? "。下方为已保存的额度。" : ""}</div>` : ""}
    ${official && account.webSync?.message ? `<div role="status" class="${account.webSync.error ? "account-error" : "official-summary"}">${escape(account.webSync.message)}</div>` : ""}
    <div class="quota-caption">剩余免费次数</div>
    <dl class="quota-grid" aria-label="任务模型剩余免费次数">
      ${Object.entries(models).map(([key, spec]) => modelCell(key, spec.label)).join("")}
    </dl>
    <details ${expanded ? "open" : ""}>
      <summary>${more}<span>${official ? "关联" : "导入"}于 ${formatTime(account.addedAt)}</span></summary>
      ${extra.length ? `<dl class="extra-quotas" aria-label="其他模型剩余免费次数">
        ${extra.map((key) => modelCell(key, extraModelLabels.get(key) || key)).join("")}
      </dl>` : ""}
      <div class="account-details">
        ${source}
        ${firefox ? "<span>记录来自已登录的 Firefox。重新同步或打开任务时会核对邮箱。</span>" : official ? `<span>积分更新于 ${formatTime(account.lastChecked)} · 网页次数以官网为准</span>` : `
          <span>每日积分　${balance(account.dailyCredits)}</span>
          <span>剩余生成时长　${balance(account.seconds, " 秒")}</span>`}
      </div>
    </details>
  </article>`;
}

export function createAccountPanel({ api, jsonBody, refresh, models, escape, syncFirefox, authorizeFirefox, openAccount }) {
  const list = $("accountList");
  const checkAll = $("checkAccounts");
  const clear = $("clearAccounts");
  const removeUnavailable = $("removeUnavailable");
  const health = $("accountHealth");
  const exportButton = $("exportAccounts");
  const exportDialog = $("accountExportDialog");
  const exportForm = $("accountExportForm");
  const toggle = $("toggleAccounts");
  const input = $("cookieFileInput");
  const notice = $("accountNotice");
  const topPages = $("accountPages");
  const bottomPages = $("accountPageBottom");
  const nav = $("accountPageNav");
  const bottomNav = $("accountPageNavBottom");
  const sizeSelect = $("accountPageSize");
  const search = $("accountSearch");
  const resetQuery = $("resetQuery");
  const query = () => search.value.trim();
  function applyQuery() {
    resetQuery.hidden = !search.value;
    page = 1;
    list.scrollTop = 0;
    render();
  }
  search.oninput = applyQuery;
  $("accountQuery").onsubmit = event => {
    event.preventDefault();
    applyQuery();
  };
  resetQuery.onclick = () => {
    search.value = "";
    applyQuery();
    search.focus();
  };
  let page = 1, size = 10, currentPages = 1, pagerKey = "";
  try {
    const saved = Number(localStorage.getItem(pageSizeKey));
    if (pageSizes.includes(saved)) size = saved;
  } catch {}
  sizeSelect.value = String(size);
  const expanded = new Map();
  const pending = new Set();
  let accounts = [];
  let signature = "";
  let checkingAll = false;
  let timer;

  function announce(message, error = false) {
    clearTimeout(timer);
    notice.textContent = message;
    notice.classList.toggle("account-error", error);
    notice.hidden = !message;
    if (message && !error) timer = setTimeout(() => { notice.hidden = true; }, 5000);
  }

  function collapse(collapsed) {
    list.hidden = collapsed;
    topPages.hidden = collapsed || !accounts.length;
    bottomPages.hidden = collapsed || currentPages <= 1;
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.title = collapsed ? "展开账号" : "收起账号";
    toggle.setAttribute("aria-label", toggle.title);
  }

  function showPager(result) {
    currentPages = result.pages;
    topPages.hidden = list.hidden || !accounts.length;
    bottomPages.hidden = list.hidden || currentPages <= 1;
    nav.hidden = currentPages <= 1;
    const key = [result.first,result.last,result.total,page,currentPages].join("/");
    if (key === pagerKey) return;
    pagerKey = key;
    $("accountRange").textContent = result.total ? `${result.first}–${result.last} / ${result.total} 个账号` : "0 个匹配账号";
    $("accountPagePosition").textContent = `第 ${page} / ${currentPages} 页`;
    nav.innerHTML = bottomNav.innerHTML = currentPages > 1 ? pagerMarkup(page,currentPages) : "";
  }

  function goToPage(target) {
    page = target;
    render();
    list.scrollTop = 0;
    if (topPages.getBoundingClientRect().top < 60) topPages.scrollIntoView({block:"start"});
  }
  nav.onclick = bottomNav.onclick = event => {
    const btn = event.target.closest("button[data-page]");
    if (!btn || btn.disabled || Number(btn.dataset.page)===page) return;
    const name = btn.getAttribute("aria-label");
    goToPage(Number(btn.dataset.page));
    const next = [...nav.querySelectorAll("button")].find(el => !el.disabled && el.getAttribute("aria-label")===name);
    (next || nav.querySelector('[aria-current="page"]'))?.focus({preventScroll:true});
  };
  sizeSelect.onchange = () => {
    size = Number(sizeSelect.value);
    try { localStorage.setItem(pageSizeKey,String(size)); } catch {}
    goToPage(1);
  };
  function reveal() {
    search.value = "";
    resetQuery.hidden = true;
    collapse(false);
    goToPage(1);
  }

  function render(next = accounts) {
    accounts = next;
    const key = JSON.stringify([accounts, query(), page, size, checkingAll, [...pending]]);
    if (key === signature) return;
    signature = key;
    const result = accountPage(accounts,query(),page,size);
    if (page !== result.page) {
      page = result.page;
      if (!list.hidden && topPages.getBoundingClientRect().top < 60) topPages.scrollIntoView({block:"start"});
    }
    showPager(result);
    $("accountCount").textContent = `${accounts.length} 个账号`;
    const summary = accountHealthSummary(accounts);
    health.textContent = `存活 ${summary.alive} · 异常 ${summary.unavailable} · 待核对 ${summary.unverified}`;
    health.title = "按最近一次查询结果统计；文件账号登录失效或查询失败计入异常，Firefox 网页快照计入待核对";
    removeUnavailable.hidden = summary.unavailable === 0;
    removeUnavailable.disabled = checkingAll || pending.size > 0;
    removeUnavailable.textContent = `清除异常账号（${summary.unavailable}）`;
    exportButton.disabled = !(query() ? result.rows : accounts).some(a=>a.source!=="official"&&a.source!=="firefox"&&a.backupAvailable!==false);
    checkAll.disabled = checkingAll || pending.size > 0 || !accounts.some((a) => a.source !== "firefox" && !a.checking);
    checkAll.title = "刷新授权和文件账号。Firefox 请在对应窗口单独同步次数。";
    checkAll.querySelector("span").textContent = checkingAll ? "刷新中…" : accounts.length > 1 ? "刷新全部额度" : "刷新额度";
    clear.hidden = accounts.length < 2 || !!query();
    clear.disabled = checkingAll;
    const focused = document.activeElement;
    const activeId = focused.closest("[data-account]")?.dataset.account;
    const activeAction = focused.dataset.action;
    for (const card of list.querySelectorAll("[data-account]")) {
      const details = card.querySelector("details");
      if (details) expanded.set(card.dataset.account, details.open);
    }
    const empty = accounts.length ? "没有匹配的账号，请修改搜索内容。" : "暂无账号。登录自己的账号查看积分，或导入已有的 JSON / TXT 文件。";
    list.innerHTML = result.rows.map((a) => {
      const row = pending.has(a.id) ? { ...a, checking: true } : a;
      return accountMarkup(row, models, escape, expanded.get(a.id) ?? accounts.length === 1);
    }).join("") || `<div class="account-empty">${empty}</div>`;
    for (const button of list.querySelectorAll('[data-action="refresh"]')) {
      button.hidden = accounts.length < 2;
      if (checkingAll) button.disabled = true;
    }
    if (activeId) {
      const card = [...list.children].find((el) => el.dataset.account === activeId);
      const target = card?.querySelector(activeAction ? `[data-action="${activeAction}"]` : "summary");
      if (target && !target.disabled) target.focus({ preventScroll: true });
    }
  }

  async function check(id) {
    if (id === undefined) checkingAll = true;
    else pending.add(id);
    render();
    announce("");
    try {
      await api("/api/accounts/check", jsonBody({ id }));
      await refresh();
    } catch (error) {
      announce(error.message, true);
    } finally {
      if (id === undefined) checkingAll = false;
      else pending.delete(id);
      render();
    }
  }

  async function saveBackup(rows) {
    try {
      const result=await downloadAccountBackups(api,jsonBody,rows);
      const detail=result.count===1 ? "JSON" : `含 ${result.count} 个 JSON 的 ZIP`;
      announce(`已下载${detail}，可从「导入账号」重新导入。`);
      return true;
    } catch(error) {
      announce(error.message||"生成账号备份失败，请刷新后重试。",true);
      return false;
    }
  }

  exportButton.onclick = () => {
    const result = accountPage(accounts,query(),page,size);
    // Freeze the displayed scope while the dialog is open. Background quota
    // refreshes must not change the membership of an approved export.
    const eligible=accounts.filter(a=>a.source!=="official"&&a.source!=="firefox"&&a.backupAvailable!==false);
    const groups = {
      all: matchingAccounts(eligible),
      page: result.rows.filter(a=>eligible.includes(a))
    };
    const choices = exportForm.elements.namedItem("scope");
    for(const radio of choices) {
      const count = groups[radio.value].length;
      const row = radio.closest("label");
      row.hidden = radio.value === "page" && result.pages === 1 && !query();
      radio.disabled = !count || row.hidden;
      row.querySelector("b").textContent = count + " 个";
    }
    $("accountExportPage").textContent = `当前页（第 ${result.page} 页）`;
    choices.value = query() && groups.page.length ? "page" : "all";
    const update = () => {
      const count = groups[choices.value]?.length || 0;
      $("accountExportDownload").disabled = !count;
      $("accountExportDownload").textContent = count ? `下载 ${count===1?"JSON":"ZIP"}（${count}）` : "没有匹配的账号";
    };
    exportForm.onchange = update;
    exportForm.onsubmit = async event => {
      event.preventDefault();
      const rows = groups[choices.value];
      $("accountExportDownload").disabled=true;
      if (rows?.length && await saveBackup(rows)) exportDialog.close();
      else update();
    };
    update();
    exportDialog.showModal();
  };
  $("accountExportCancel").onclick = () => exportDialog.close();
  exportDialog.onclose = () => { exportForm.onchange = exportForm.onsubmit = null; };
  toggle.onclick = () => collapse(!list.hidden);
  list.onclick = async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button || button.disabled) return;
    const id = button.closest("[data-account]").dataset.account;
    const account = accounts.find((item) => item.id === id);
    if (!account) return;
    if (button.dataset.action === "export") {
      button.disabled=true;
      try { await saveBackup([account]); }
      finally { button.disabled=false; }
      return;
    }
    if (button.dataset.action === "open-account") {
      button.disabled = true;
      try { await openAccount(account); }
      finally { button.disabled = false; }
      return;
    }
    if (button.dataset.action === "firefox-sync") return syncFirefox(account);
    if (button.dataset.action === "firefox-auth") return authorizeFirefox(account);
    if (button.dataset.action === "web") {
      button.disabled = true;
      try {
        await api("/api/official/" + (account.webSyncing ? "web-cancel" : "web-sync"), jsonBody({ id }));
        await refresh();
      } catch (error) { announce(error.message, true); }
      finally { button.disabled = false; }
      return;
    }
    if (button.dataset.action === "refresh") return check(id);
    if (button.dataset.action !== "delete") return;
    const question = account.source === "official"
      ? `解除 ${account.email} 在本程序中的关联并移除本地授权？官网账号将保留。`
      : `确认从本地删除账号 ${account.email || account.name || ""}？`;
    if (!confirm(question)) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
      await refresh();
      expanded.delete(id);
    } catch (error) { announce(error.message, true); }
  };
  checkAll.onclick = () => check();
  removeUnavailable.onclick = async () => {
    const count = accountHealthSummary(accounts).unavailable;
    if (!count) return;
    if (!confirm(`确定从本地账号池清除 ${count} 个异常的文件账号？登录失效和查询失败的账号都会清除，其中查询失败可能只是暂时的网络问题。清除前会在本机 data/unavailable-removal-backups 保存完整账号列表。`)) return;
    removeUnavailable.disabled = true;
    try {
      const result = await api("/api/accounts/remove-unavailable", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Action": "remove-unavailable-accounts" },
        body: "{}",
      });
      await refresh();
      announce(`已清除 ${result.removed} 个异常账号；原始账号列表已备份在本机。`);
    } catch (error) { announce(error.message, true); }
    finally { removeUnavailable.disabled = false; }
  };
  clear.onclick = async () => {
    if (!confirm(`确认清空全部 ${accounts.length} 个本地账号，并解除本程序中的官方授权？`)) return;
    try {
      await api("/api/accounts/clear", { method: "POST" });
      page=1;
      await refresh();
      expanded.clear();
    } catch (error) { announce(error.message, true); }
  };
  $("importCookies").onclick = () => input.click();
  input.onchange = async () => {
    const files = [...input.files];
    if (!files.length) return;
    $("importCookies").disabled = true;
    try {
      const items = await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() })));
      const { added, updated, invalid } = await api("/api/accounts/import", jsonBody({ items }));
      if (added) reveal();
      else collapse(false);
      announce(`导入完成，新增 ${added} 个，更新 ${updated} 个，无效 ${invalid} 个。已保存导入内容，之后可从账号卡片导出。`, Boolean(invalid));
      await refresh();
    } catch (error) { announce(error.message, true); }
    finally {
      $("importCookies").disabled = false;
      input.value = "";
    }
  };
  return { render, reveal };
}
