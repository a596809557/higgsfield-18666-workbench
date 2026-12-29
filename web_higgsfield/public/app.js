import { createAccountPanel } from "./account-panel.js";
import { createOfficialLogin } from "./official-login.js";
import { createBrowserLogin } from "./browser-login.js";
import { createRouting } from "./task-routing.js";
import { createFirefox } from "./firefox.js";
import { createVideoSummary, summarizeVideoQuotas } from "./video-summary.js";
import { createKeyPage } from "./api-key.js";
import { initUpdater } from "./update-ui.js";

const $ = (id) => document.getElementById(id);

let state = null;
let selected = { image: [], audio: [], video: [] };
let pendingSlotUpload = null;
let pendingDirectUploadKind = null;
let assetUploadBusy = false;
let pendingAssetDeleteId = null;
let pendingTaskDeleteId = null;
let pendingLibraryUploadKind = null;
let mentionMatches = [];
let mentionActiveIndex = 0;
let renderSignatures = { assets: "", slots: "", tasks: "", logs: "", browsers: "" };
let editingAssetTitleId = null;

const slotLimit = { image: 20, audio: 10, video: 10 };
const accepts = {
  image: "image/*",
  audio: "audio/*",
  video: "video/*",
};
const AUTO_ASSET_PROMPT_KEY = "higgsfield.autoAssetPrompt";
const GLOBAL_PROMPT_PREFIX_KEY = "higgsfield.globalPromptPrefix";
const EDITOR_SETTINGS_KEY = "higgsfield.editorSettings";
const MODEL_LIMITS = {
  kling_4_5_preview: {
    label: "Kling-4.5-preview",
    resolutions: ["480P"],
    min: 3,
    max: 45,
    slots: { image: 10, audio: 0, video: 0 },
  },
  muse_video_2_0: {
    label: "Muse2.0",
    resolutions: ["720P"],
    min: 4,
    max: 20,
    slots: { image: 20, audio: 5, video: 5 },
  },
  seedance_2_6: {
    label: "Seedance-2.6",
    resolutions: ["720P"],
    min: 4,
    max: 30,
    slots: { image: 30, audio: 10, video: 10 },
  },
  seedance_2_6_flash: {
    label: "Seedance-2.6-Flash",
    resolutions: ["720P"],
    min: 4,
    max: 30,
    slots: { image: 10, audio: 5, video: 5 },
  },
  cameo: {
    label: "Cameo (Isekai)",
    resolutions: ["1080P"],
    min: 4,
    max: 30,
    slots: { image: 10, audio: 0, video: 1 },
    noRatioDuration: true,
  },
  happy_wan: {
    label: "HappyWan",
    resolutions: ["480P", "720P", "1080P"],
    min: 2,
    max: 45,
    slots: { image: 10, audio: 5, video: 5 },
  },
  magi_2_5: {
    label: "Magi 2.5",
    resolutions: ["1080P"],
    min: 4,
    max: 30,
    slots: { image: 50, audio: 10, video: 10 },
  },
  animation_studio_video: {
    label: "Anime Studio",
    resolutions: ["480P", "1080P"],
    min: 3, max: 45, slots: { image: 10, audio: 0, video: 0 },
  },
  hf_mult_motion_control: {
    label: "Higgsfield Genjutsu",
    resolutions: ["480P", "720P"],
    min: 4, max: 30, slots: { image: 30, audio: 0, video: 1 },
    noRatioDuration: true,
  },
  muse_image_2_0: {
    label: "Muse Image 2.0",
    resolutions: ["1K", "2K"],
    min: 0, max: 0, slots: { image: 10, audio: 0, video: 0 },
    noDuration: true, imageOutput: true,
  },
};
const MODEL_ORDER = ["kling_4_5_preview","muse_video_2_0","seedance_2_6","cameo",
  "animation_studio_video","hf_mult_motion_control","muse_image_2_0",
  "seedance_2_6_flash","happy_wan","magi_2_5"];
const renderVideoSummary = createVideoSummary(Object.fromEntries(MODEL_ORDER
  .filter(key=>!MODEL_LIMITS[key].imageOutput).map(key=>[key,MODEL_LIMITS[key]])));
const accountPanel = createAccountPanel({ api, jsonBody, refresh, models: MODEL_LIMITS, escape: escapeHtml,
  openAccount: a => firefox.openAccount(a),
  syncFirefox: a => firefox.sync(a), authorizeFirefox: a => officialLogin.forFirefox(a) });
const officialLogin = createOfficialLogin({ api, jsonBody, refresh, onConnected: accountPanel.reveal });
const browserLogin = createBrowserLogin({ api, refresh, onConnected: accountPanel.reveal });
const routing = createRouting({ api, jsonBody, refresh, modelLabel: (key) => MODEL_LIMITS[key]?.label || key,
  openFirefox: task => firefox.openTask(task), syncFirefox: account => firefox.sync(account) });
const firefox = createFirefox({api,jsonBody,refresh,reveal:accountPanel.reveal,select:routing.selectFirefox});
const keyPage = createKeyPage(api);

// Keep the editor mounted across menu changes, including browser Back/Forward.
function showCurrentPage() {
  const accounts = location.hash === "#/accounts" ||
    (!location.hash && new URLSearchParams(location.search).get("firefox") === "1");
  const keys = location.hash === "#/api-key";
  $("workspacePage").hidden = accounts || keys;
  $("accountsPage").hidden = !accounts;
  $("keyPage").hidden = !keys;
  keyPage.show(keys);
  if (accounts && state) accountPanel.render(state.accounts);
  const active = keys ? $("keyLink") : accounts ? $("accountsLink") : $("workspaceLink");
  document.querySelector(".main-menu [aria-current]")?.removeAttribute("aria-current");
  active.setAttribute("aria-current", "page");
  document.title = active.textContent.trim() + " · Higgsfield";
  hideMentionPopup();
  $("firefoxNotice").hidden = true;
  window.scrollTo(0, 0);
}
showCurrentPage();
window.addEventListener("hashchange", showCurrentPage);

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, options);
  } catch {
    throw new Error("无法连接本地服务（服务未启动或已退出），请重新运行“启动_Higgsfield_Web_Node版.bat”并刷新页面");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function jsonBody(data) {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
}

function selectHasValue(id, value) {
  const el = $(id);
  return Boolean(el && [...el.options].some((option) => option.value === value));
}

function fillModelSelect() {
  const el = $("model");
  if (!el) return;
  el.innerHTML = MODEL_ORDER.map((key) => `<option value="${key}">${escapeHtml(MODEL_LIMITS[key].label)} (${key})</option>`).join("");
}

function showQuota() {
  const model=$("model").value;
  if (MODEL_LIMITS[model]?.imageOutput) {
    const summary=summarizeVideoQuotas(state?.accounts || [],[model]);
    const amount=summary.models[0]?.remaining;
    $("modelQuota").textContent=amount==null ? "图片额度未提供" : "图片可用 "+amount+" 次";
    $("modelQuota").title="Muse Image 免费次数，不计入视频额度汇总";
    return;
  }
  const cell=[...$("videoModels").children].find(node=>node.dataset.model===model)?.querySelector("dd");
  const value = cell?.firstChild?.textContent;
  $("modelQuota").textContent = value && /^\d/.test(value) ? "可用 " + value + " 次" : "额度未提供";
  $("modelQuota").title = cell?.parentElement.title || "";
}

function showParams() {
  const limits = MODEL_LIMITS[$("model").value];
  const auto = limits.noRatioDuration;
  const image = limits.imageOutput;
  const ratio = $("ratio").value;
  const [w, h] = ratio.split(":").map(Number);
  $("ratioView").textContent = auto ? "跟随视频" : ratio + (w === h ? " · 方形" : w > h ? " · 横屏" : " · 竖屏");
  $("modelView").textContent = (limits === MODEL_LIMITS.kling_4_5_preview ? "Kling 4.5" : limits.label)
    + (auto || image ? "" : " (" + limits.min + "–" + limits.max + "s)");
  $("resolutionView").textContent = $("resolution").value.toLowerCase();
  const slider = $("seconds");
  slider.min = limits.min;
  slider.max = limits.max;
  slider.value = $("duration").value;
  slider.disabled = !!(auto || image);
  slider.parentElement.hidden = !!(auto || image);
  slider.parentElement.parentElement.hidden = !!image;
  slider.parentElement.parentElement.title = $("duration").title;
  $("minSec").textContent = limits.min + "s";
  $("maxSec").textContent = limits.max + "s";
  $("secView").textContent = image ? "" : auto ? "跟随视频" : slider.value + " 秒";
  slider.style.setProperty("--fill", image ? "0%" : (slider.value - limits.min) * 100 / (limits.max - limits.min) + "%");
  showQuota();
}

$("seconds").oninput = () => {
  $("duration").value = $("seconds").value;
  showParams();
  saveEditorSettings();
};
function syncModelOptions(preferredResolution, preferredDuration) {
  const modelKey = $("model")?.value || MODEL_ORDER[0];
  const limits = MODEL_LIMITS[modelKey] || MODEL_LIMITS[MODEL_ORDER[0]];
  const resEl = $("resolution");
  const durEl = $("duration");
  const ratioEl = $("ratio");
  const klingWrap = $("klingModeWrap");
  const klingMode = $("klingMode")?.value === "reference" ? "reference" : "frames";
  if (klingWrap) klingWrap.style.display = modelKey === "kling_4_5_preview" ? "" : "none";
  if ($("animeControls")) $("animeControls").style.display = modelKey === "animation_studio_video" ? "" : "none";
  if ($("genjutsuControls")) $("genjutsuControls").style.display = modelKey === "hf_mult_motion_control" ? "" : "none";
  if ($("museImageControls")) $("museImageControls").style.display = modelKey === "muse_image_2_0" ? "" : "none";
  if (limits.slots) {
    slotLimit.image = modelKey === "kling_4_5_preview" ? (klingMode === "reference" ? 10 : 2) :
      modelKey === "hf_mult_motion_control" && $("genjutsuMode")?.value === "replace" ? 10 : limits.slots.image;
    slotLimit.audio = limits.slots.audio;
    slotLimit.video = limits.slots.video;
    if (selected.image.length > slotLimit.image) selected.image = selected.image.slice(0, slotLimit.image);
    if (selected.audio.length > slotLimit.audio) selected.audio = selected.audio.slice(0, slotLimit.audio);
    if (selected.video.length > slotLimit.video) selected.video = selected.video.slice(0, slotLimit.video);
  }
  if (resEl) {
    const keep = String(preferredResolution || resEl.value || "").toUpperCase();
    resEl.innerHTML = limits.resolutions.map((item) => `<option value="${item}">${item}</option>`).join("");
    resEl.value = limits.resolutions.includes(keep) ? keep : limits.resolutions[0];
    resEl.disabled = modelKey === "cameo";
  }
  if (durEl) {
    const keep = limits.noDuration ? 0 : Number(preferredDuration || durEl.value) || 5;
    const clamped = Math.max(limits.min, Math.min(limits.max, keep));
    const options = [];
    for (let i = limits.min; i <= limits.max; i++) options.push(`<option value="${i}">${i}</option>`);
    durEl.innerHTML = options.join("");
    durEl.value = String(clamped);
    durEl.disabled = Boolean(limits.noRatioDuration || limits.noDuration);
    durEl.title = limits.noDuration ? "图片模型不需要时长" :
      limits.noRatioDuration ? "自动沿用参考视频的时长" : "";
  }
  if (ratioEl) {
    ratioEl.disabled = Boolean(limits.noRatioDuration);
    ratioEl.title = limits.noRatioDuration ? "自动沿用参考视频的画幅" : "";
  }
  showParams();
  if (state) {
    renderSignatures.slots = "";
    renderSlots();
  }
}

function loadEditorSettings() {
  let settings = {};
  try {
    settings = JSON.parse(localStorage.getItem(EDITOR_SETTINGS_KEY) || "{}");
  } catch {}
  const modelEl = $("model");
  if (modelEl && settings.model && MODEL_LIMITS[settings.model]) modelEl.value = settings.model;
  if ($("klingMode") && (settings.klingMode === "frames" || settings.klingMode === "reference")) {
    $("klingMode").value = settings.klingMode;
  }
  if ($("genjutsuMode") && ["motion","replace"].includes(settings.genjutsuMode))
    $("genjutsuMode").value=settings.genjutsuMode;
  for (const key of ["animeStyle","animePalette","animeTempo","animeDirection","animeLanguage","animeFps"]) {
    if ($(key) && settings[key] !== undefined) $(key).value=String(settings[key]);
  }
  syncModelOptions(settings.resolution, settings.duration);
  if ($("ratio") && settings.ratio && selectHasValue("ratio", String(settings.ratio))) {
    $("ratio").value = String(settings.ratio);
  }
}

function saveEditorSettings() {
  localStorage.setItem(EDITOR_SETTINGS_KEY, JSON.stringify({
    model: $("model")?.value || MODEL_ORDER[0],
    klingMode: $("klingMode")?.value || "frames",
    ratio: $("ratio")?.value || "9:16",
    resolution: $("resolution")?.value || "720P",
    duration: $("duration")?.value || "5",
    genjutsuMode: $("genjutsuMode")?.value || "motion",
    animeStyle: $("animeStyle")?.value || "",
    animePalette: $("animePalette")?.value || "",
    animeTempo: $("animeTempo")?.value || "auto",
    animeDirection: $("animeDirection")?.value || "auto",
    animeLanguage: $("animeLanguage")?.value || "",
    animeFps: $("animeFps")?.value || "24",
  }));
}

function shortName(name, max = 16) {
  if (!name) return "素材";
  if (name.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const suffix = dot > 0 ? name.slice(dot) : "";
  return `${name.slice(0, Math.max(4, max - suffix.length - 3))}...${suffix}`;
}

function nameWithoutExtension(name) {
  const text = String(name || "素材").trim();
  return text.replace(/\.[^.\\/]+$/, "") || text;
}

function assetTitle(asset) {
  if (asset?.title) return String(asset.title).trim();
  return nameWithoutExtension(asset?.name);
}

function selectedAssetPromptPrefix() {
  const parts = [];
  selected.image.forEach((id, index) => {
    const asset = findAsset(id);
    if (asset) parts.push(`图${index + 1}是${assetTitle(asset)}`);
  });
  selected.audio.forEach((id, index) => {
    const asset = findAsset(id);
    if (asset) parts.push(`音频${index + 1}是${assetTitle(asset)}`);
  });
  selected.video.forEach((id, index) => {
    const asset = findAsset(id);
    if (asset) parts.push(`视频${index + 1}是${assetTitle(asset)}`);
  });
  return parts.length ? `${parts.join("，")}。` : "";
}

function stripAssetPromptPrefix(prompt, task) {
  const text = String(prompt || "");
  const parts = [];
  (task.images || []).forEach((id, index) => {
    const asset = findAsset(id);
    if (asset) parts.push(`图${index + 1}是${assetTitle(asset)}`);
  });
  (task.audios || []).forEach((id, index) => {
    const asset = findAsset(id);
    if (asset) parts.push(`音频${index + 1}是${assetTitle(asset)}`);
  });
  (task.videos || []).forEach((id, index) => {
    const asset = findAsset(id);
    if (asset) parts.push(`视频${index + 1}是${assetTitle(asset)}`);
  });
  if (!parts.length) return text;
  const prefix = `${parts.join("，")}。`;
  return text.startsWith(`${prefix}\n`) ? text.slice(prefix.length + 1) : text.startsWith(prefix) ? text.slice(prefix.length).trimStart() : text;
}

function promptWithAssetPrefix(prompt) {
  const parts = [];
  const globalPrefix = ($("globalPromptPrefix")?.value || "").trim();
  if (globalPrefix) parts.push(globalPrefix);
  if ($("autoAssetPrompt")?.checked) {
    const assetPrefix = selectedAssetPromptPrefix();
    if (assetPrefix) parts.push(assetPrefix);
  }
  const body = String(prompt || "").trim();
  if (body) parts.push(body);
  return parts.join("\n");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function findAsset(id) {
  for (const kind of ["image", "audio", "video"]) {
    const asset = (state.assets?.[kind] || []).find((item) => item.id === id);
    if (asset) return asset;
  }
  return null;
}

function taskStatusInfo(task) {
  const raw = String(task.status || "待提交");
  if(task.retryAt && !task.taskId) {
    const switching=task.retryGroup>task.retryAccounts?.length;
    const label=switching?"等待换号":task.retryKind==="busy"?"账号忙，等待重试":"等待重试";
    return {text:`${label} · 第 ${(task.retryCount||0)+1}/${task.retryLimit} 次`,tone:"retrying"};
  }
  if(raw==="重试失败") return {text:task.retryLimit?`已停止重试 · ${task.retryCount}/${task.retryLimit}`:"自动重试已关闭",tone:"failed"};
  if(raw==="生成失败" || (task.failure?.stage==="generation" && raw.includes("失败")))
    return {text:"生成失败",tone:"failed"};
  if(raw.includes("账号忙") && !task.taskId) return {text:"账号忙，等待重试",tone:"taskqueue"};
  if (raw === "核对免费次数") return { text:raw, tone:"submit" };
  if (raw === "等待官网确认") return { text: "等待官网确认", tone: "queued" };
  if (raw === "需核对") return { text: raw, tone: "failed" };
  const lower = raw.toLowerCase();
  if (raw.includes("轮询排队") || raw.includes("排队轮询")) return { text: "轮询排队", tone: "taskqueue" };
  if (raw.includes("任务排队") || raw.includes("排队中")) return { text: "本地排队", tone: "taskqueue" };
  if (lower.includes("queued") || lower.includes("pending") || lower.includes("created")) return { text: "平台排队", tone: "queued" };
  if (lower.includes("in_progress") || lower.includes("processing") || lower.includes("running") || raw.includes("生成")) return { text: "生成中", tone: "running" };
  if (lower.includes("completed") || lower.includes("done") || raw.includes("完成")) return { text: "已完成", tone: "done" };
  if (lower.includes("fail") || lower.includes("error") || raw.includes("失败") || raw.includes("重试")) return { text: raw.includes("重试") ? raw.replace(/^.*?轮询重试/, "轮询重试") : "失败", tone: "failed" };
  if (raw.includes("账号忙")) return { text: raw, tone: "taskqueue" };
  if (raw.includes("待提交")) return { text: raw, tone: "idle" };
  if (raw.includes("提交")) return { text: raw, tone: "submit" };
  return { text: raw, tone: "idle" };
}

function taskErrorSummary(error) {
  const text = String(error || "").replace(/\s+/g, " ");
  if (!text) return "";
  if (text.includes("HTTP 429") || text.includes("concurrent_jobs_limit") || text.includes("rate_limit_reached")) return "平台当前限制并发或请求频率，请稍后再试";
  if (text.includes("Job not found")) return "任务 ID 查不到，建议删除旧任务后重新提交";
  if (text.includes("Failed to fetch")) return "浏览器页面请求失败，刷新 Higgsfield 页面或重新抓钥匙";
  return shortName(text, 86);
}

function failureHint(task) {
  if(task.failure?.specific===false)
    return task.failure.provider_code ? "平台只给出了错误码和通用提示，没有说明具体原因。" : "平台没有说明具体原因。";
  if(!task.failure && task.taskId && /生成失败。请重试。$/.test(task.error||""))
    return "原记录只有通用提示，可以重新查询平台是否有更多信息。";
  return "";
}

let failureView=0;
function showFailure(task,index) {
  const view=++failureView;
  const read=$("failureRead");
  const canRead=!!task.taskId && !task.output && !["web","firefox"].includes(task.execution);
  $("failureTitle").textContent=`#${index+1} · 失败详情`;
  function fill(t) {
    const f=t.failure;
    $("failureMeta").textContent=[task.modelLabel || task.model, f?.provider_status && "平台状态 "+f.provider_status,
      f?.provider_code && "错误码 "+f.provider_code, f?.checked_at && "查询时间 "+new Date(f.checked_at).toLocaleString("zh-CN")]
      .filter(Boolean).join(" · ");
    $("failureReason").textContent=f?.message || task.error || "没有可显示的错误信息。";
    $("failureHint").textContent=[failureHint(t),canRead && "查询只读取原任务，不会重新生成。"].filter(Boolean).join(" ");
  }
  fill(task);
  read.hidden=!canRead;
  read.disabled=false;
  read.onclick=async()=>{
    read.disabled=true;
    $("failureHint").textContent="正在查询原任务…";
    try {
      const options=jsonBody({});
      options.headers["X-Workbench-Action"]="failure-detail";
      const {failure}=await api(`/api/tasks/${task.id}/failure-detail`,options);
      if(failureView===view) fill({...task,failure});
      await refresh();
    } catch(e) {
      if(failureView===view) $("failureHint").textContent=e.message;
    } finally {
      if(failureView===view) read.disabled=false;
    }
  };
  $("failureDialog").showModal();
}
$("failureClose").onclick=()=>$("failureDialog").close();

function allMentionAssets() {
  const items = [];
  for (const kind of ["image", "audio", "video"]) {
    for (const asset of state?.assets?.[kind] || []) {
      items.push({ ...asset, kind, label: `${kind === "image" ? "图" : kind === "audio" ? "音" : "视"} ${assetTitle(asset)}` });
    }
  }
  return items;
}

function mentionInfo() {
  const input = $("prompt");
  const before = input.value.slice(0, input.selectionStart);
  const lineStart = Math.max(before.lastIndexOf("\n") + 1, 0);
  const line = before.slice(lineStart);
  const at = line.lastIndexOf("@");
  if (at < 0) return null;
  const query = line.slice(at + 1);
  if (/\s/.test(query)) return null;
  return {
    start: lineStart + at,
    end: input.selectionStart,
    caret: input.selectionStart,
    query: query.toLowerCase(),
  };
}

function hideMentionPopup() {
  $("mentionPopup").style.display = "none";
  mentionMatches = [];
}

function textareaCaretRect(textarea, position) {
  const style = getComputedStyle(textarea);
  const mirror = document.createElement("div");
  const properties = [
    "boxSizing", "width", "height", "overflowX", "overflowY", "borderTopWidth", "borderRightWidth",
    "borderBottomWidth", "borderLeftWidth", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "fontStyle", "fontVariant", "fontWeight", "fontStretch", "fontSize", "fontSizeAdjust", "lineHeight",
    "fontFamily", "textAlign", "textTransform", "textIndent", "textDecoration", "letterSpacing",
    "wordSpacing", "tabSize", "MozTabSize"
  ];
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.wordWrap = "break-word";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  for (const prop of properties) mirror.style[prop] = style[prop];
  mirror.textContent = textarea.value.slice(0, position);
  const marker = document.createElement("span");
  marker.textContent = textarea.value.slice(position, position + 1) || ".";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const textareaRect = textarea.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  const mirrorRect = mirror.getBoundingClientRect();
  const left = textareaRect.left + (markerRect.left - mirrorRect.left) - textarea.scrollLeft;
  const top = textareaRect.top + (markerRect.top - mirrorRect.top) - textarea.scrollTop;
  const height = markerRect.height || parseFloat(style.lineHeight) || 18;
  document.body.removeChild(mirror);
  return { left, top, height };
}

function showMentionPopup(matches) {
  mentionMatches = matches;
  mentionActiveIndex = 0;
  const popup = $("mentionPopup");
  popup.innerHTML = matches.map((asset, index) =>
    `<div class="mention-item ${index === 0 ? "active" : ""}" data-mention-index="${index}">${asset.label}</div>`
  ).join("");
  const input = $("prompt");
  const info = mentionInfo();
  const caret = textareaCaretRect(input, info?.caret ?? input.selectionStart);
  const popupWidth = 300;
  const left = Math.min(Math.max(8, caret.left), window.innerWidth - popupWidth - 8);
  const top = Math.min(caret.top + caret.height + 6, window.innerHeight - 250);
  popup.style.left = `${left}px`;
  popup.style.top = `${Math.max(8, top)}px`;
  popup.style.display = "block";
  document.querySelectorAll("[data-mention-index]").forEach((el) => {
    el.onmousedown = (event) => {
      event.preventDefault();
      chooseMention(Number(el.dataset.mentionIndex));
    };
  });
}

function updateMentionPopup() {
  const info = mentionInfo();
  if (!info) return hideMentionPopup();
  const matches = allMentionAssets().filter((asset) =>
    assetTitle(asset).toLowerCase().includes(info.query)
  ).slice(0, 12);
  if (!matches.length) return hideMentionPopup();
  showMentionPopup(matches);
}

function chooseMention(index = mentionActiveIndex) {
  const asset = mentionMatches[index];
  const info = mentionInfo();
  if (!asset || !info) return hideMentionPopup();
  const input = $("prompt");
  const mentionName = assetTitle(asset).replace(/\.[^.]+$/, "");
  input.value = input.value.slice(0, info.start) + `@${mentionName} ` + input.value.slice(info.end);
  const cursor = info.start + mentionName.length + 2;
  input.setSelectionRange(cursor, cursor);
  addAssetToSlot(asset.kind, asset.id);
  hideMentionPopup();
  input.focus();
}

function renderAccounts() {
  renderVideoSummary(state?.accounts || []);
  showQuota();
  routing.render(state);
  firefox.render(state);
  officialLogin.render(state?.officialLogin);
  browserLogin.render(state?.browserImport);
  if (!$("accountsPage").hidden) accountPanel.render(state.accounts);
  const proxyHint = $("proxyHint");
  if (proxyHint) {
    const ports = state?.ports || {};
    const items = Object.entries(ports).map(([port, info]) => {
      const text = info?.connected ? (info.hasPage ? "已就绪" : "已连接") : "待启动";
      return `代理${Number(port) - 19221}(${port}):${text}`;
    });
    proxyHint.textContent = `请求代理（自动启动，无需登录）：${items.join(" · ") || "检测中"}`;
  }
}

function renderLogs() {
  $("logs").textContent = (state.logs || []).join("\n");
  $("logs").scrollTop = $("logs").scrollHeight;
}

function addAssetToSlot(kind, id, index = null) {
  if (slotLimit[kind] <= 0) return alert(`当前模型不支持添加${kind === "video" ? "视频" : kind === "audio" ? "音频" : "图片"}素材`);
  if (selected[kind].includes(id)) return;
  if (index !== null && index >= 0 && index < slotLimit[kind]) {
    selected[kind][index] = id;
    selected[kind] = selected[kind].filter(Boolean);
  } else {
    if (selected[kind].length >= slotLimit[kind]) return alert("槽位已满，右键移除一个槽位后再添加。");
    selected[kind].push(id);
  }
  renderSlots();
}

async function deleteAsset(id) {
  const asset = findAsset(id);
  if (!asset) return;
  selected.image = selected.image.filter((item) => item !== id);
  selected.audio = selected.audio.filter((item) => item !== id);
  selected.video = selected.video.filter((item) => item !== id);
  await api(`/api/assets/${id}`, { method: "DELETE" });
  pendingAssetDeleteId = null;
  await refresh();
}

async function renameAsset(id, title) {
  const asset = findAsset(id);
  if (!asset) return;
  const nextTitle = String(title || "").trim() || nameWithoutExtension(asset.name);
  if (nextTitle === assetTitle(asset)) return;
  await api(`/api/assets/${id}/rename`, jsonBody({ title: nextTitle }));
  await refresh();
}

async function saveTaskAs(id) {
  const task = state.tasks.find((item) => item.id === id);
  const image = task?.model === "muse_image_2_0";
  const response = await fetch(`/api/tasks/${id}/file`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  const mime=response.headers.get("content-type")?.split(";")[0] || "";
  const extension=image ? ({"image/png":"png","image/jpeg":"jpg","image/webp":"webp"}[mime]) : "mp4";
  if (!extension) throw new Error("生成图片格式不受支持");
  const filename = `higgsfield_${task?.taskId || id}.${extension}`;
  const blob = await response.blob();
  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [image ? { description:"图片",accept:{"image/png":[".png"],"image/jpeg":[".jpg"],"image/webp":[".webp"]} }
        : { description: "MP4 视频", accept: { "video/mp4": [".mp4"] } }],
    });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  URL.revokeObjectURL(a.href);
  a.remove();
}

function ensurePreviewModal() {
  let modal = $("videoPreviewModal");
  if (modal) return modal;
  modal = document.createElement("div");
  modal.id = "videoPreviewModal";
  modal.className = "video-preview-modal";
  modal.innerHTML = `
    <div class="video-preview-backdrop" data-close-preview></div>
    <div class="video-preview-panel">
      <div class="video-preview-head">
        <strong id="videoPreviewTitle">视频预览</strong>
        <button data-close-preview>关闭</button>
      </div>
      <video id="videoPreviewPlayer" controls autoplay playsinline></video>
      <img id="imagePreviewPlayer" alt="生成图片预览" style="display:none;max-width:100%;max-height:75vh;object-fit:contain">
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelectorAll("[data-close-preview]").forEach((el) => {
    el.onclick = closeVideoPreview;
  });
  return modal;
}

function closeVideoPreview() {
  const modal = $("videoPreviewModal");
  const player = $("videoPreviewPlayer");
  if (player) {
    player.pause();
    player.removeAttribute("src");
    player.load();
  }
  const image=$("imagePreviewPlayer");
  if (image) {image.removeAttribute("src");image.style.display="none";}
  if (modal) modal.classList.remove("show");
}

function openVideoPreview(id) {
  const task = state.tasks.find((item) => item.id === id);
  const modal = ensurePreviewModal();
  const player = $("videoPreviewPlayer");
  const image=task?.model==="muse_image_2_0";
  $("videoPreviewTitle").textContent = `${image ? "图片" : "视频"}预览 ${task?.taskId ? `#${task.taskId}` : ""}`;
  player.style.display=image ? "none" : "";
  $("imagePreviewPlayer").style.display=image ? "block" : "none";
  if (image) $("imagePreviewPlayer").src=`/api/tasks/${id}/file?inline=1&t=${Date.now()}`;
  else player.src = `/api/tasks/${id}/file?inline=1&t=${Date.now()}`;
  modal.classList.add("show");
  if (!image) player.play().catch(() => {});
}

const libraryDialog = $("libraryDialog");
function syncLibrarySelection() {
  if (!libraryDialog.open) return;
  const ids = new Set(Object.values(selected).flat().filter(Boolean));
  $("libraryCount").textContent = "已选 " + ids.size + " 个素材";
  libraryDialog.querySelectorAll(".asset").forEach(card => {
    card.classList.toggle("picked", ids.has(card.dataset.id));
  });
}
$("openLibrary").onclick = () => {
  libraryDialog.showModal();
  syncLibrarySelection();
};
$("closeLibrary").onclick = $("libraryDone").onclick = () => libraryDialog.close();
libraryDialog.addEventListener("click", event => {
  if (event.target !== libraryDialog) return;
  const box = libraryDialog.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom) libraryDialog.close();
});
window.addEventListener("hashchange", () => libraryDialog.close());

function renderAssets() {
  if (editingAssetTitleId) return;
  const signature = JSON.stringify({
    assets: state.assets,
    pendingAssetDeleteId,
  });
  if (renderSignatures.assets === signature) return;
  renderSignatures.assets = signature;
  for (const kind of ["image", "audio", "video"]) {
    const el = $(`${kind}Library`);
    el.innerHTML = (state.assets?.[kind] || []).map((asset) => {
      const preview = kind === "image"
        ? `<img src="/api/assets/${asset.id}/preview" alt="">`
        : `<span>${kind === "audio" ? "AUDIO" : "VIDEO"}</span>`;
      const status = "提交时自动上传";
      return `<div class="asset" data-kind="${kind}" data-id="${asset.id}" title="左键加入槽位，右键删除素材">
        <input class="asset-title" data-asset-title="${asset.id}" value="${escapeHtml(assetTitle(asset))}" title="素材提示名，自动拼提示词会使用这里" />
        <div class="asset-preview">${preview}</div>
        <div class="asset-file" title="${escapeHtml(asset.name)}">${escapeHtml(shortName(asset.name, 18))}</div>
        <div class="asset-status">${status}</div>
        ${pendingAssetDeleteId === asset.id
          ? `<div class="inline-confirm"><button class="danger" data-confirm-asset-delete="${asset.id}">确认删除</button><button data-cancel-asset-delete>取消</button></div>`
          : ""}
      </div>`;
    }).join("") || `<div class="hint">暂无素材</div>`;
  }
  syncLibrarySelection();
  document.querySelectorAll(".asset").forEach((el) => {
    el.onclick = () => addAssetToSlot(el.dataset.kind, el.dataset.id);
    el.oncontextmenu = (event) => {
      event.preventDefault();
      pendingAssetDeleteId = el.dataset.id;
      renderAssets();
    };
  });
  document.querySelectorAll("[data-asset-title]").forEach((input) => {
    input.onclick = (event) => event.stopPropagation();
    input.oncontextmenu = (event) => event.stopPropagation();
    input.onfocus = () => {
      editingAssetTitleId = input.dataset.assetTitle;
      input.select();
    };
    input.oncompositionstart = () => {
      input.dataset.composing = "1";
    };
    input.oncompositionend = () => {
      input.dataset.composing = "";
    };
    input.onkeydown = (event) => {
      if (event.isComposing || input.dataset.composing === "1") return;
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      } else if (event.key === "Escape") {
        input.value = assetTitle(findAsset(input.dataset.assetTitle));
        input.blur();
      }
    };
    input.onblur = () => {
      const id = input.dataset.assetTitle;
      editingAssetTitleId = null;
      renderSignatures.assets = "";
      renameAsset(id, input.value).catch((err) => alert(err.message || err));
    };
  });
  document.querySelectorAll("[data-confirm-asset-delete]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      deleteAsset(btn.dataset.confirmAssetDelete).catch((err) => alert(err.message || err));
    };
  });
  document.querySelectorAll("[data-cancel-asset-delete]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      pendingAssetDeleteId = null;
      renderAssets();
    };
  });
}

function openSlotFilePicker(kind, index) {
  if (assetUploadBusy) return alert("已有素材正在上传，请稍后重试");
  pendingSlotUpload = { kind, index };
  pendingDirectUploadKind = null;
  pendingLibraryUploadKind = kind;
  $("fileInput").accept = accepts[kind];
  $("fileInput").multiple = false;
  $("fileInput").click();
}

function renderSlots() {
  updateDirectUploadButtons();
  const signature = JSON.stringify({
    selected,
    slotLimit,
    assets: state.assets,
  });
  if (renderSignatures.slots === signature) return;
  renderSignatures.slots = signature;
  syncLibrarySelection();
  const count = Object.values(selected).flat().filter(Boolean).length;
  $("references").hidden = !count;
  $("clearSelectedAssets").hidden = !count;
  for (const [kind, limit] of Object.entries(slotLimit)) {
    $(`${kind}Count`).textContent = limit > 0 ? `${selected[kind].length}/${limit}` : "不支持";
    $(`${kind}Slots`).parentElement.hidden = limit <= 0 || !selected[kind].some(Boolean);
    if (limit <= 0) {
      $(`${kind}Slots`).innerHTML = `<div class="hint">当前模型不支持此素材</div>`;
      continue;
    }
    const html = [];
    const isKlingFrames = $("model")?.value === "kling_4_5_preview" && $("klingMode")?.value !== "reference" && kind === "image";
    for (let i = 0; i < limit; i++) {
      const id = selected[kind][i];
      const asset = id ? findAsset(id) : null;
      const emptyLabel = isKlingFrames ? (i === 0 ? "+ 首帧" : "+ 尾帧") : "+";
      const body = !asset ? emptyLabel : kind === "image" ? `<img src="/api/assets/${asset.id}/preview" alt="">` : shortName(assetTitle(asset), 14);
      const tip = asset
        ? "右键移除：" + assetTitle(asset)
        : isKlingFrames
          ? (i === 0 ? "左键选择首帧图片 (start_image)" : "左键选择尾帧图片 (end_image)")
          : "左键选择文件";
      html.push(`<div class="slot${asset ? " filled" : isKlingFrames ? " frame" : " empty"}" data-kind="${kind}" data-index="${i}" title="${tip}">${body}</div>`);
    }
    $(`${kind}Slots`).innerHTML = html.join("");
  }
  document.querySelectorAll(".slot").forEach((el) => {
    el.onclick = () => {
      const kind = el.dataset.kind;
      const index = Number(el.dataset.index);
      if (!selected[kind][index]) openSlotFilePicker(kind, index);
    };
    el.oncontextmenu = (event) => {
      event.preventDefault();
      const kind = el.dataset.kind;
      const index = Number(el.dataset.index);
      if (selected[kind][index]) {
        selected[kind].splice(index, 1);
        renderSlots();
      }
    };
  });
}

function updateDirectUploadButtons() {
  document.querySelectorAll("[data-direct-upload]").forEach((button) => {
    const kind = button.dataset.directUpload;
    const limit = slotLimit[kind] || 0;
    button.hidden = limit === 0;
    button.disabled = assetUploadBusy || selected[kind].length >= limit;
    button.title = button.disabled && limit > 0
      ? selected[kind].length >= limit ? "当前模型的素材槽位已满" : "正在上传素材"
      : "从本机上传并直接加入当前任务";
  });
}

let submittingBatch = false;
function queuePost(path,body) {
  const options=jsonBody(body);
  options.headers["X-Workbench-Action"]="queue-policy";
  return api(path,options);
}
const timeOf=at=>new Date(at).toLocaleTimeString("zh-CN",{hour12:false,hour:"2-digit",minute:"2-digit",second:"2-digit"});
$("retrySettings").onclick=()=>{
  if(!state?.retryPolicy) return;
  $("retryMax").value=state.retryPolicy.maxRetries;
  $("retryInterval").value=state.retryPolicy.intervalSeconds;
  $("retryProblem").hidden=true;
  $("retryDialog").showModal();
};
$("retryClose").onclick=()=>$("retryDialog").close();
$("retryForm").onsubmit=async event=>{
  event.preventDefault();
  $("retrySave").disabled=true;
  try{
    const result=await queuePost("/api/queue/retry-policy",{maxRetries:$("retryMax").valueAsNumber,intervalSeconds:$("retryInterval").valueAsNumber});
    state.retryPolicy=result.retryPolicy;
    $("retryDialog").close();
    renderBatch();
  }catch(e){$("retryProblem").textContent=e.message;$("retryProblem").hidden=false;}
  finally{$("retrySave").disabled=false;}
};
function retrySummary(t){
  const time=t.retryAt>Date.now()?"下次 "+timeOf(t.retryAt):t.queueReason || "等待空闲账号";
  if(t.retryGroup)
    return `${t.error} · 重试账号 ${Math.max(1,t.retryGroup-1)}/3 · 本账号 ${t.retryWithin}/3 · ${time}`;
  return `间隔 ${t.retryInterval} 秒 · ${time}`;
}
function renderBatch() {
  const policy=state.retryPolicy;
  $("retrySettings").hidden=!policy;
  if(policy) $("retrySettings").textContent=policy.maxRetries?`重试设置 · 最多 ${policy.maxRetries} 次`:"重试设置 · 已关闭";
  const batch = state.parallelSubmit;
  const button = $("parallelSubmit");
  button.hidden = !batch;
  if (!batch) return;
  const local = state.tasks.filter(t => t.status === "任务排队" && !t.retryAt).length;
  const delayed=state.tasks.filter(t=>t.retryAt && !t.taskId).length;
  const remote = state.tasks.filter(t => t.taskId && !t.output && !["failed","done"].includes(taskStatusInfo(t).tone)).length;
  $("queueStats").textContent = [local && `本地排队 ${local}`, delayed && `等待重试 ${delayed}`, remote && `平台处理中 ${remote}`].filter(Boolean).join(" · ");
  button.disabled = submittingBatch || batch.checking || !batch.ids.length || !batch.accountCount;
  button.textContent = submittingBatch || batch.checking ? "核对次数中…" : "并行提交" + (batch.ids.length ? ` (${batch.ids.length})` : "");
  button.title = !batch.ids.length ? "暂无可提交任务" : !batch.accountCount ? "暂无满足额度条件的空闲账号，请刷新额度或等待任务完成" : "勾选待提交和本地排队任务，仅使用免费次数";
}
function checkedBatch() {
  return [...$("batchRows").querySelectorAll("input:checked")].map(input => input.value);
}
function updateBatchCount() {
  const count = checkedBatch().length;
  $("batchConfirm").disabled = !count || submittingBatch;
  $("batchConfirm").textContent = `确认提交 ${count} 条`;
}
function openBatch(onlyId) {
  const batch = state.parallelSubmit;
  if (!batch || submittingBatch || batch.checking) return;
  const ids = new Set(batch.ids);
  $("batchPolicy").textContent = `可用文件导入账号 ${batch.accountCount} 个。每个账号本机最多同时处理 ${batch.limit} 条，实际以平台为准。`;
  const rows = $("batchRows");
  rows.replaceChildren();
  state.tasks.forEach((task, i) => {
    if (!ids.has(task.id) || (onlyId && onlyId !== task.id)) return;
    const row = document.createElement("label");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = true;
    check.value = task.id;
    const label = document.createElement("span");
    label.textContent = `#${i+1} · ${task.modelLabel || task.model} · ${task.duration}s · ${task.prompt || "无提示词"}`;
    label.title = label.textContent;
    row.append(check,label);
    rows.append(row);
  });
  updateBatchCount();
  if (rows.childElementCount) $("parallelDialog").showModal();
}
$("parallelSubmit").onclick = () => openBatch();
$("batchRows").onchange = updateBatchCount;
$("batchCancel").onclick = () => $("parallelDialog").close();
$("batchConfirm").onclick = async () => {
  const ids = checkedBatch();
  if (!ids.length || submittingBatch) return;
  submittingBatch = true;
  $("parallelDialog").close();
  renderBatch();
  const notice = $("batchFeedback");
  notice.hidden = false;
  notice.textContent = "正在刷新免费次数，暂未发送生成请求…";
  try {
    const options = jsonBody({ids,freeOnly:true});
    options.headers["X-Workbench-Action"] = "parallel-free";
    const result = await api("/api/tasks/submit-batch", options);
    notice.textContent = `本轮开始提交 ${result.started} 条，保留待提交 ${result.held} 条。实际进度见各任务状态。`;
  } catch (error) {
    notice.textContent = error.message || "请先核对列表，避免重复提交。";
  } finally {
    submittingBatch = false;
    renderBatch();
    await refresh().catch(() => {});
  }
};

function renderTasks() {
  renderBatch();
  const signature = JSON.stringify({
    tasks: state.tasks,
    assets: state.assets,
    pendingTaskDeleteId,
  });
  if (renderSignatures.tasks === signature) return;
  renderSignatures.tasks = signature;
  $("tasks").innerHTML = (state.tasks || []).map((task, index) => {
    const assets = [...(task.images || []), ...(task.audios || []), ...(task.videos || [])].map((id) => {
      const asset = findAsset(id);
      if (!asset) return "";
      const body = asset.kind === "image" ? `<img src="/api/assets/${asset.id}/preview">` : escapeHtml(shortName(assetTitle(asset), 12));
      return `<div class="chip" title="${escapeHtml(assetTitle(asset))}">${body}</div>`;
    }).join("");
    const status = taskStatusInfo(task);
    const errorText = status.tone === "retrying" ? retrySummary(task) :
      task.queueReason ? task.queueReason + (task.waitUntil ? " · "+timeOf(task.waitUntil)+" 后可用" : "") :
      status.tone === "failed" && task.failure ? taskErrorSummary([task.failure.provider_code,task.failure.message,
        task.failure.specific===false && "平台未说明具体原因"].filter(Boolean).join(" · ")) :
      status.tone === "failed" || task.status === "待提交" ? taskErrorSummary(task.error) :
      task.status === "任务排队" && task.execution === "import" ? task.autoSubmit
        ? "已自动入队，按空闲账号和免费额度调度" : "等待本地调度，可勾选并行提交" :
      status.tone === "queued" && task.taskId ? "已送达平台，无需重复提交" : "";
    const canSubmit = !task.taskId && !task.output && !["taskqueue", "queued", "running", "submit", "retrying"].includes(status.tone);
    return `<article class="task">
      <div class="task-no">#${index + 1}</div>
      <div class="task-content">
        <div class="task-prompt">${escapeHtml(task.prompt)}</div>
          ${task.freeOnly ? '<div class="route-chip">并行提交 · 仅免费</div>' : task.execution === "firefox" ? '<div class="route-chip">Firefox · 官网确认</div>' : task.execution === "web" ? '<div class="route-chip">官网确认 · 手动生成</div>' : task.execution === "credits" ? '<div class="route-chip">官方积分 · 需确认费用</div>' : ""}
        <div class="task-meta">${escapeHtml(task.modelLabel || MODEL_LIMITS[task.model]?.label || "旧任务")}${task.accountEmail ? ` · ${escapeHtml(task.accountEmail)}` : ""} · ${escapeHtml(task.ratio)} · ${escapeHtml(task.resolution)}${task.model==="muse_image_2_0" ? "" : " · "+escapeHtml(task.duration)+"s"}</div>
        <div class="task-assets">${assets}</div>
        <div class="task-status-box ${status.tone}">
          <strong>${escapeHtml(status.text)}${status.tone==="failed" && task.error ? `<button type="button" class="failure-link" data-failure="${index}">查看原因</button>` : ""}</strong>
          ${errorText ? `<span>${escapeHtml(errorText)}</span>` : ""}
        </div>
      </div>
      <div class="task-actions">
        ${pendingTaskDeleteId === task.id
          ? `<button class="danger" data-confirm-task-delete="${task.id}">确认</button><button data-cancel-task-delete>取消</button>`
          : `${task.retryAt && !task.taskId ? `<button data-stop-retry="${task.id}">停止重试</button>` : routing.actions(task, canSubmit)}
            <button data-edit="${task.id}">编辑</button>
            ${["web","firefox"].includes(task.execution) ? "" : task.output ? `<button data-preview="${task.id}">预览</button><button data-download="${task.id}">下载</button>` : `<button disabled>预览</button><button disabled>下载</button>`}
            <button class="danger" data-delete="${task.id}">删除</button>`}
      </div>
    </article>`;
  }).join("") || `<div class="hint">暂无任务</div>`;
  routing.bind(state.tasks || []);
  document.querySelectorAll("[data-failure]").forEach(btn=>{
    const index=Number(btn.dataset.failure), task=state.tasks[index];
    btn.onclick=()=>showFailure(task,index);
  });
  document.querySelectorAll("[data-stop-retry]").forEach(btn=>{
    btn.onclick=async()=>{
      btn.disabled=true;
      try { await queuePost("/api/tasks/"+btn.dataset.stopRetry+"/cancel-retry",{});await refresh(); }
      catch(e){btn.disabled=false;alert(e.message);}
    };
  });
  document.querySelectorAll("[data-free-retry]").forEach(btn => {
    btn.onclick = () => openBatch(btn.dataset.freeRetry);
  });
  document.querySelectorAll("[data-poll]").forEach((btn) => {
    btn.onclick = () => api(`/api/tasks/${btn.dataset.poll}/poll`, { method: "POST" })
      .then(refresh)
      .catch((err) => alert(err.message || err));
  });
  document.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.onclick = () => editTask(btn.dataset.edit);
  });
  document.querySelectorAll("[data-preview]").forEach((btn) => {
    btn.onclick = () => openVideoPreview(btn.dataset.preview);
  });
  document.querySelectorAll("[data-delete]").forEach((btn) => {
    btn.onclick = () => {
      pendingTaskDeleteId = btn.dataset.delete;
      renderTasks();
    };
  });
  document.querySelectorAll("[data-confirm-task-delete]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/tasks/${btn.dataset.confirmTaskDelete}`, { method: "DELETE" });
      pendingTaskDeleteId = null;
      await refresh();
    };
  });
  document.querySelectorAll("[data-cancel-task-delete]").forEach((btn) => {
    btn.onclick = () => {
      pendingTaskDeleteId = null;
      renderTasks();
    };
  });
  document.querySelectorAll("[data-download]").forEach((btn) => {
    btn.onclick = () => saveTaskAs(btn.dataset.download)
      .catch((err) => {
        if (err?.name === "AbortError" || String(err?.message || err).includes("aborted")) return;
        alert(err.message || err);
      });
  });
}

function editTask(id) {
  const task = state.tasks.find((item) => item.id === id);
  if (!task) return;
  $("prompt").value = task.rawPrompt || stripAssetPromptPrefix(task.prompt, task);
  if (task.model && MODEL_LIMITS[task.model]) $("model").value = task.model;
  if ($("genjutsuMode")) $("genjutsuMode").value=task.genjutsuMode || "motion";
  for (const key of ["animeStyle","animePalette","animeTempo","animeDirection","animeLanguage","animeFps"]) {
    if ($(key) && task[key] !== undefined) $(key).value=String(task[key]);
  }
  routing.choose(task);
  $("ratio").value = task.ratio || "9:16";
  syncModelOptions(task.resolution, task.duration);
  saveEditorSettings();
  selected.image = [...(task.images || [])].filter((assetId) => findAsset(assetId));
  selected.audio = [...(task.audios || [])].filter((assetId) => findAsset(assetId));
  selected.video = [...(task.videos || [])].filter((assetId) => findAsset(assetId));
  syncModelOptions(task.resolution,task.duration);
  renderSlots();
  $("prompt").scrollIntoView({ behavior: "smooth", block: "center" });
  $("prompt").focus();
}

function renderTurnstileBanner() {
  const banner = $("turnstileBanner");
  const text = $("turnstileBannerText");
  if (!banner || !text) return;
  const active = state?.activeTurnstile;
  if (!active) {
    banner.classList.remove("show");
    return;
  }
  text.textContent = `需要人机验证：${active.modelLabel || ""}（${active.accountEmail || ""}）— 请点击弹出的小窗完成验证`;
  banner.classList.add("show");
}

async function refresh() {
  state = await api("/api/state");
  selected.image = selected.image.filter((id) => findAsset(id));
  selected.audio = selected.audio.filter((id) => findAsset(id));
  selected.video = selected.video.filter((id) => findAsset(id));
  renderTurnstileBanner();
  renderAccounts();
  renderAssets();
  renderSlots();
  renderTasks();
  renderLogs();
}

$("fileInput").onchange = async () => {
  const files = [...$("fileInput").files];
  const slotUpload = pendingSlotUpload;
  const directKind = pendingDirectUploadKind;
  const uploadKind = pendingLibraryUploadKind;
  pendingSlotUpload = null;
  pendingDirectUploadKind = null;
  pendingLibraryUploadKind = null;
  $("fileInput").value = "";
  $("fileInput").accept = "image/*,audio/*,video/*";
  $("fileInput").multiple = true;
  if (!files.length) {
    return;
  }
  if (assetUploadBusy) return alert("已有素材正在上传，请稍后重试");
  if (directKind && (slotLimit[directKind] <= 0 ||
      files.length > slotLimit[directKind] - selected[directKind].length)) {
    return alert("所选文件超过当前模型的剩余素材槽位，请减少文件后重试");
  }
  assetUploadBusy = true;
  $("directUploadStatus").textContent = `正在上传 ${files.length} 个素材…`;
  updateDirectUploadButtons();
  try {
    const fd = new FormData();
    for (const file of files) fd.append("files", file, file.name);
    if (uploadKind) fd.append("kind", uploadKind);
    const result = await api("/api/assets/upload", { method: "POST", body: fd });
    await refresh();
    const added = result.added || [];
    if (slotUpload) {
      const asset = added.find((item) => item.kind === slotUpload.kind);
      if (asset) addAssetToSlot(slotUpload.kind, asset.id, slotUpload.index);
    } else if (directKind) {
      for (const asset of added.filter((item) => item.kind === directKind)) {
        addAssetToSlot(directKind, asset.id);
      }
    }
    $("directUploadStatus").textContent = directKind
      ? `已上传并加入 ${added.length} 个素材` : `已上传 ${added.length} 个素材`;
    if (!added.length) alert("没有可用素材。请检查文件格式是否受支持。");
  } catch (error) {
    $("directUploadStatus").textContent = "上传失败";
    alert(error.message || error);
  } finally {
    assetUploadBusy = false;
    updateDirectUploadButtons();
  }
};

document.querySelectorAll("[data-direct-upload]").forEach((btn) => {
  btn.onclick = () => {
    const kind = btn.dataset.directUpload;
    if (assetUploadBusy || selected[kind].length >= slotLimit[kind]) return;
    pendingSlotUpload = null;
    pendingDirectUploadKind = kind;
    pendingLibraryUploadKind = kind;
    $("fileInput").accept = accepts[kind];
    $("fileInput").multiple = true;
    $("fileInput").click();
  };
});

document.querySelectorAll("[data-add-kind]").forEach((btn) => {
  btn.onclick = () => {
    if (assetUploadBusy) return alert("已有素材正在上传，请稍后重试");
    const kind = btn.dataset.addKind;
    pendingSlotUpload = null;
    pendingDirectUploadKind = null;
    pendingLibraryUploadKind = kind;
    $("fileInput").accept = accepts[kind];
    $("fileInput").multiple = true;
    $("fileInput").click();
  };
});

$("addTask").onclick = async () => {
  const model = $("model").value;
  const rawPrompt = $("prompt").value.trim();
  const globalPrefix = ($("globalPromptPrefix")?.value || "").trim();
  const images = slotLimit.image > 0 ? selected.image.slice(0, slotLimit.image) : [];
  const audios = slotLimit.audio > 0 ? selected.audio.slice(0, slotLimit.audio) : [];
  const videos = slotLimit.video > 0 ? selected.video.slice(0, slotLimit.video) : [];

  if (model === "cameo") {
    if (!images.length) return alert("Cameo (Isekai) 至少需要添加 1 张人物/场景参考图（最多 10 张）");
    if (!videos.length && !rawPrompt && !globalPrefix) return alert("Cameo (Isekai) 请添加 1 个参考视频(4~30s)，或填写提示词");
  } else if (model === "hf_mult_motion_control") {
    if (videos.length !== 1 || !images.length ||
      ($("genjutsuMode")?.value==="replace" && images.length>10))
      return alert("Genjutsu 需要 1 个参考视频和至少 1 张参考图；物体替换最多 10 张参考图");
    if ($("genjutsuMode")?.value==="replace" && !rawPrompt && !globalPrefix)
      return alert("物体替换需要提示词");
  } else {
    if (!rawPrompt && !globalPrefix) return alert("请先填写提示词");
  }

  saveEditorSettings();
  const prompt = promptWithAssetPrefix(rawPrompt);
  try {
    const route = routing.selection();
    const autoSubmit = route.execution === "import";
    const request = jsonBody({
      model,
      ...route,
      autoSubmit,
      klingMode: model === "kling_4_5_preview" ? ($("klingMode")?.value || "frames") : "frames",
      genjutsuMode: $("genjutsuMode")?.value || "motion",
      animeStyle: $("animeStyle")?.value || "",
      animePalette: $("animePalette")?.value || "",
      animeTempo: $("animeTempo")?.value || "auto",
      animeDirection: $("animeDirection")?.value || "auto",
      animeLanguage: $("animeLanguage")?.value || "",
      animeFps: Number($("animeFps")?.value || 24),
      prompt,
      rawPrompt,
      images,
      audios,
      videos,
      ratio: $("ratio").value,
      resolution: $("resolution").value,
      duration: $("duration").value,
    });
    if (autoSubmit) request.headers["X-Workbench-Action"] = "ui-auto-submit";
    await api("/api/tasks", request);
    await refresh();
  } catch (error) {
    alert(error.message || error);
  }
};

if ($("clearSelectedAssets")) {
  $("clearSelectedAssets").onclick = () => {
    selected = { image: [], audio: [], video: [] };
    renderSignatures.slots = "";
    renderSlots();
  };
}

$("clearLogs").onclick = () => {
  $("logs").textContent = "";
};

if ($("clearTasks")) {
  $("clearTasks").onclick = async () => {
    if (!state?.tasks?.length) return;
    if (!confirm(`确认清空全部 ${state.tasks.length} 条任务？（已下载到本地的视频不会被删除）`)) return;
    try {
      await api("/api/tasks/clear", { method: "POST" });
      pendingTaskDeleteId = null;
      renderSignatures.tasks = "";
      await refresh();
    } catch (error) {
      alert(error.message || error);
    }
  };
}

if ($("focusTurnstileBtn")) {
  $("focusTurnstileBtn").onclick = () => api("/api/turnstile/focus", { method: "POST" }).catch((err) => alert(err.message || err));
}
if ($("cancelTurnstileBtn")) {
  $("cancelTurnstileBtn").onclick = () => api("/api/turnstile/cancel", { method: "POST" }).then(() => refresh()).catch((err) => alert(err.message || err));
}

if ($("autoAssetPrompt")) {
  $("autoAssetPrompt").checked = localStorage.getItem(AUTO_ASSET_PROMPT_KEY) !== "0";
  $("autoAssetPrompt").onchange = () => {
    localStorage.setItem(AUTO_ASSET_PROMPT_KEY, $("autoAssetPrompt").checked ? "1" : "0");
  };
}

if ($("globalPromptPrefix")) {
  $("globalPromptPrefix").value = localStorage.getItem(GLOBAL_PROMPT_PREFIX_KEY) || "";
  const saveGlobalPrefix = () => {
    localStorage.setItem(GLOBAL_PROMPT_PREFIX_KEY, $("globalPromptPrefix").value);
  };
  $("globalPromptPrefix").addEventListener("input", saveGlobalPrefix);
  $("globalPromptPrefix").addEventListener("change", saveGlobalPrefix);
}

fillModelSelect();
loadEditorSettings();
showParams();
$("model").onchange = () => {
  syncModelOptions();
  saveEditorSettings();
};
if ($("klingMode")) {
  $("klingMode").onchange = () => {
    syncModelOptions();
    saveEditorSettings();
  };
}
if ($("genjutsuMode")) $("genjutsuMode").onchange=()=>{
  syncModelOptions();saveEditorSettings();
};
["ratio", "resolution", "duration"].forEach((id) => {
  if ($(id)) $(id).onchange = () => { showParams(); saveEditorSettings(); };
});
["animeStyle","animePalette","animeTempo","animeDirection","animeLanguage","animeFps"].forEach((id) => {
  if ($(id)) $(id).onchange = saveEditorSettings;
});


document.addEventListener("contextmenu", (event) => {
  if (event.target.closest(".slot") || event.target.closest(".asset")) event.preventDefault();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("videoPreviewModal")?.classList.contains("show")) {
    closeVideoPreview();
  }
});

$("prompt").addEventListener("input", updateMentionPopup);
$("prompt").addEventListener("click", () => setTimeout(updateMentionPopup, 0));
$("prompt").addEventListener("keydown", (event) => {
  if ($("mentionPopup").style.display !== "block") return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    mentionActiveIndex = Math.min(mentionActiveIndex + 1, mentionMatches.length - 1);
    showMentionPopup(mentionMatches);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    mentionActiveIndex = Math.max(mentionActiveIndex - 1, 0);
    showMentionPopup(mentionMatches);
  } else if (event.key === "Enter" || event.key === "Tab") {
    event.preventDefault();
    chooseMention();
  } else if (event.key === "Escape") {
    hideMentionPopup();
  }
});

async function pollState() {
  const status = $("serviceStatus");
  try {
    await refresh();
    $("connectionError").hidden = true;
    if (status.dataset.state !== "online") {
      status.dataset.state = "online";
      status.textContent = "本地服务已连接";
    }
  } catch (error) {
    status.dataset.state = "offline";
    status.textContent = "本地服务未连接";
    $("connectionError").textContent = error.message;
    $("connectionError").hidden = false;
  } finally {
    setTimeout(pollState, 3000);
  }
}
pollState();
initUpdater();
