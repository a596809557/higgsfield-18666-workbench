// Authenticated, localhost-only gateway for the 18666 workbench.
import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { summarizeVideoQuotas } from "../web_higgsfield/public/video-summary.js";
import { videoError } from "../web_higgsfield/job-failure.mjs";
import { uploadReference, uploadImages, mediaLimits, frameDraft, frameResult } from "./frame.mjs";

const sizes = {
  "480P": ["480x854", "854x480"],
  "720P": ["720x1280", "1280x720"],
  "1080P": ["1080x1920", "1920x1080"],
};
const referenceFields = new Set(["input_reference", "input_reference[]", "image[]", "images[]"]);
const textLimit = 256 * 1024;
const imagesLimit = 100 * 1024 * 1024;

function modelInfo(id, spec) {
  const { minDuration, maxDuration } = spec;
  const resolutions = (spec.resolutions || []).filter(r => Object.hasOwn(sizes, r));
  const durations = Number.isInteger(minDuration) && Number.isInteger(maxDuration) &&
    minDuration > 0 && maxDuration >= minDuration && maxDuration <= 99
    ? Array.from({ length: maxDuration - minDuration + 1 }, (_, i) => minDuration + i) : [];
  return {
    id, object: "model", created: 0, owned_by: "higgsfield", type: "video", name: spec.label || id,
    minDuration, maxDuration, durations, resolutions, sizes: resolutions.flatMap(r => sizes[r]),
    qualities: resolutions.map(r => r.toLowerCase()), ratios: resolutions.length ? ["9:16", "16:9"] : [],
    referenceImage: mediaLimits[id][0] > 0, minReferenceImages: ["cameo","hf_mult_motion_control"].includes(id) ? 1 : 0,
    maxReferenceImages: mediaLimits[id][0],
    minReferenceVideos: id === "hf_mult_motion_control" ? 1 : 0,
    maxReferenceVideos: mediaLimits[id][1],
  };
}
const fail = (status, code, message, param = null) => {
  throw Object.assign(new Error(message), { status, code, param });
};
const bad = (param, message) => fail(400, "invalid_parameter", message, param);
function json(res, data, status = 200) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
async function parseBody(req, files) {
  const binary = files && /^multipart\/form-data\b/i.test(req.headers["content-type"] || "");
  const budget = binary ? imagesLimit + textLimit + 65536 : textLimit;
  const tooLarge = () => fail(413, "body_too_large", binary
    ? "图片合计最大 100 MiB，文本字段最大 256 KiB。" : "请求体不能超过 256 KiB。");
  if (Number(req.headers["content-length"]) > budget) tooLarge();
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    if ((length += chunk.length) > budget) tooLarge();
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const type = req.headers["content-type"] || "";
  let parsed;
  if (/^application\/json\b/i.test(type)) {
    try { parsed = JSON.parse(bytes.toString("utf8")); } catch { bad(null, "请发送有效的 JSON。"); }
  } else if (/^(multipart\/form-data|application\/x-www-form-urlencoded)\b/i.test(type)) {
    let fields;
    try { fields = await new Response(bytes, { headers: { "content-type": type } }).formData(); }
    catch { bad(null, "表单无法解析。"); }
    parsed = Object.create(null);
    let textBytes = 0, imageBytes = 0;
    for (const [k, v] of fields) {
      if (binary && referenceFields.has(k)) {
        if (typeof v === "string") bad(k, "请上传图片文件，不支持文本或 URL。");
        if ((imageBytes += v.size) > imagesLimit) tooLarge();
        files.push(v);
        continue;
      }
      if (typeof v === "string" && (textBytes += Buffer.byteLength(k) + Buffer.byteLength(v)) > textLimit)
        tooLarge();
      if (typeof v !== "string" || Object.hasOwn(parsed, k)) bad(k, "仅支持单值文本字段。");
      parsed[k] = v;
    }
  } else fail(415, "unsupported_media_type", "请使用 JSON 或文本表单。");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) bad(null, "请求体必须是对象。");
  return parsed;
}

function lastUserText(messages) {
  const last = Array.isArray(messages) && messages.findLast(m => m?.role === "user");
  if (!last) bad("messages", "至少需要一条 user 消息。");
  if (typeof last.content === "string") return last.content;
  if (Array.isArray(last.content) && last.content.every(p => p?.type === "text" && typeof p.text === "string"))
    return last.content.map(p => p.text).join("\n");
  bad("messages", "仅支持 user 消息的文本内容。");
}

function draft(body, state, chat, fileCount) {
  const keys = ["model","seconds","size","execution","account_id","image_ids","video_ids","genjutsu_mode",
    ...(chat ? ["messages","stream","temperature","top_p","max_tokens","max_completion_tokens","n"] : ["prompt"])];
  for (const k of Object.keys(body)) if (!keys.includes(k)) bad(k, "此示例不支持该参数。");
  if (body.stream !== undefined && typeof body.stream !== "boolean") bad("stream", "stream 必须是布尔值。");
  if (body.n !== undefined && body.n !== 1) bad("n", "一次仅创建一条草稿。");
  const prompt = chat ? lastUserText(body.messages) : body.prompt;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 32000) bad("prompt", "请输入 1 至 32000 个字符。");
  const { model, execution = "import", account_id: accountId, image_ids: images = [],
    video_ids:videos = [] } = body;
  if (typeof model !== "string" || !Object.hasOwn(state.models, model) || !Object.hasOwn(mediaLimits, model))
    fail(404, "model_not_found", "模型不存在，请检查 /v1/models。", "model");
  const spec = state.models[model];
  const seconds = body.seconds ?? "4";
  if (!["number","string"].includes(typeof seconds) || !/^[1-9]\d?$/.test(String(seconds)) ||
      Number(seconds) < spec.minDuration || Number(seconds) > spec.maxDuration)
    bad("seconds", "时长超出该模型范围，单位为整秒。");
  const size = body.size ?? sizes[spec.resolutions[0]][0];
  const resolution = spec.resolutions.find(r => sizes[r]?.includes(size));
  if (!resolution) bad("size", "该模型不支持此尺寸，请参阅模型表。");
  if (fileCount && Object.hasOwn(body,"image_ids")) bad("image_ids","文件和 image_ids 请二选一。");
  const count = fileCount || images?.length;
  if (!Array.isArray(images) || count > mediaLimits[model][0] ||
      images.some(id => typeof id !== "string" || !state.assets.image.some(a => a.id === id)) ||
      (model === "cameo" && !count)) bad("image_ids", "请检查本机图片素材 ID、数量和模型要求。");
  if (!Array.isArray(videos) || videos.length > mediaLimits[model][1] ||
      videos.some(id => typeof id !== "string" || !state.assets.video.some(a => a.id === id)) ||
      (model === "hf_mult_motion_control" && (videos.length !== 1 || !count ||
        (body.genjutsu_mode === "replace" && count > 10))))
    bad("video_ids", "请检查参考视频、参考图和模型要求。");
  if (!["import","web","firefox","credits"].includes(execution)) bad("execution", "未知任务方式。");
  if (execution === "import") {
    if (accountId !== undefined) bad("account_id", "文件账号由工作台在提交时分配。");
  } else {
    const source = execution === "firefox" ? "firefox" : "official";
    if (!state.accounts.some(a => a.id === accountId && a.source === source && a.status !== "invalid"))
      bad("account_id", "账号不存在、已失效或与任务方式不符。");
    if (execution === "credits" && !state.creditModels.includes(model)) bad("model", "该模型不支持积分生成。");
  }
  return { prompt: prompt.trim(), model, execution, accountId, duration: String(seconds), images, videos,
    genjutsuMode:body.genjutsu_mode === "replace" ? "replace" : "motion",
    ...(model === "kling_4_5_preview" ? { klingMode: count > 2 ? "reference" : "frames" } : {}),
    ratio: size === sizes[resolution][0] ? "9:16" : "16:9", resolution };
}

function video(task, file = {}) {
  const raw = String(task.status || "");
  const retrying = /等待重试|轮询重试|准备重试/.test(raw);
  const failed = task.output ? file.failed === true : !retrying && /失败|取消|failed|error|cancel|官网已完成/i.test(raw);
  const complete = Boolean(task.output && file.ready);
  const queued = /待提交|排队|等待|需核对/.test(raw);
  const status = complete ? "completed" : failed ? "failed" : queued ? "queued" : "in_progress";
  const action = raw === "待提交" ? "confirm_in_workbench" : raw === "等待官网确认" ? "confirm_on_website"
    : raw === "需核对" ? "check_history" : null;
  return { id: "video_" + task.id, object: "video", created_at: Math.floor(task.createdAt / 1000),
    model: task.model, seconds: String(task.duration), size: sizes[task.resolution]?.[task.ratio === "9:16" ? 0 : 1],
    status, progress: complete ? 100 : 0, completed_at: null, expires_at: null, remixed_from_video_id: null,
    error: status === "failed" ? file.failed ? {code:"download_failed", message:"多次下载未获得可用视频。"}
      : raw === "官网已完成" ? {code:"content_unavailable",message:"官网手动完成的任务请到官网取回视频。"} : videoError(task) : null,
    ...(complete && file.storage==="frame-r2-v1" ? {storage:"frame-r2-v1",storage_expires_ms:file.expires} : {}),
    requires_action: action, content_available: complete };
}

function sendChat(res, v, stream) {
  const base = { id: "chatcmpl-" + randomUUID(), created: v.created_at, model: v.model, video_id: v.id };
  const content = v.requires_action ? "已创建视频任务 " + v.id + "。请按 requires_action 完成确认。" :
    v.status === "failed" ? "视频任务 " + v.id + " 提交失败，请查询任务详情。" :
    "视频任务 " + v.id + " 已自动入队，无需在工作台逐条点击提交。";
  if (!stream) return json(res, { ...base, object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] });
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
  for (const [delta, finish_reason] of [[{ role: "assistant" }, null], [{ content }, null], [{}, "stop"]]) {
    res.write("data: " + JSON.stringify({ ...base, object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
}

export function createGateway(key, upstreamPort = 18666) {
  if (!/^[A-Za-z0-9_-]{24,128}$/.test(key || "")) throw new Error("请先设置 24 至 128 位的 HF_LOCAL_API_KEY。");
  const expected = Buffer.from("Bearer " + key);
  return createManagedGateway(header => {
    const auth = Buffer.from(header);
    return auth.length === expected.length && timingSafeEqual(auth, expected);
  }, upstreamPort);
}

export function createManagedGateway(authorize, upstreamPort) {
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) throw new Error("无效的本地端口。");
  const upstream = "http://127.0.0.1:" + upstreamPort;
  async function call(path, data, requestId, action, range) {
    const multipart = data instanceof FormData;
    const headers = data && !multipart ? { "content-type": "application/json" } : {};
    if (requestId) headers["Idempotency-Key"] = requestId;
    if (action) headers["X-Workbench-Action"] = action;
    if (range && /^bytes=\d+-\d*$/.test(range)) headers.Range = range;
    const response = await fetch(upstream + path, {
      method: data ? "POST" : "GET", redirect: "error",
      signal: AbortSignal.timeout(path.endsWith("/file") || multipart ? 180000 : 20000),
      headers, body: multipart ? data : data ? JSON.stringify(data) : undefined,
    });
    if (requestId && response.status === 409) {
      await response.body?.cancel();
      fail(409, "idempotency_conflict", "此幂等键已用于不同的任务参数，请核对工作台记录。");
    }
    if (!response.ok) fail(502, "upstream_error", "工作台未能完成请求，请检查本地任务记录。");
    return response;
  }
  return createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    try {
      const port = req.socket.localPort;
      if (!["127.0.0.1:" + port, "localhost:" + port].includes(req.headers.host) ||
          (req.headers.origin && req.headers.origin !== "http://" + req.headers.host))
        fail(403, "forbidden", "仅允许本机客户端请求。");
      if (authorize(req.headers.authorization || "") !== true)
        fail(401, "invalid_api_key", "请检查本地兼容服务的 Bearer 密钥。");
      const { pathname, searchParams } = new URL(req.url, "http://localhost");
      const endpoint = req.method + " " + pathname;
      if (endpoint === "POST /api/v1/media") return json(res, await uploadReference(req, call));
      const frame = pathname.startsWith("/api/v1/");
      const item = frame ? /^GET \/api\/v1\/videos\/(?:video_)?([0-9a-f-]{36})(\/file)?$/.exec(endpoint)
        : /^GET \/v1\/videos\/video_([0-9a-f-]{36})(\/content)?$/.exec(endpoint);
      const chat = endpoint === "POST /v1/chat/completions";
      if (!item && !chat && !["GET /v1/models","GET /v1/higgsfield/quotas","GET /v1/higgsfield/accounts","POST /v1/videos",
          "GET /api/v1/me","POST /api/v1/videos"].includes(endpoint))
        fail(404, "not_found", "接口不存在或方法不支持。");
      const files = [];
      const body = req.method === "POST" ? await parseBody(req, endpoint === "POST /v1/videos" ? files : null) : null;
      const state = await (await call("/api/state")).json();
      const keys = Object.keys(state.models).filter(k => Object.hasOwn(mediaLimits, k));
      if (endpoint === "GET /api/v1/me") return json(res, { videoModels: keys.map(id =>
        ({ id, name:state.models[id].label, enabled:true, ...state.models[id] })) });
      if (endpoint === "GET /v1/models") return json(res, { object: "list", data: keys.map(id => modelInfo(id, state.models[id])) });
      if (endpoint === "GET /v1/higgsfield/quotas")
        return json(res, { object: "higgsfield.quotas", ...summarizeVideoQuotas(state.accounts, keys) });
      if (endpoint === "GET /v1/higgsfield/accounts")
        return json(res, { object: "list", data: state.accounts.filter(a => ["firefox","official"].includes(a.source))
          .map(a => ({ id: a.id, source: a.source, status: a.status, email_hint: (a.email || "").slice(0, 2) + "***" })) });
      if (item) {
        const task = state.tasks.find(t => t.id === item[1] && !t.deleted);
        if (!task) fail(404, "video_not_found", "未找到本地任务。");
        const filePath = "/api/tasks/" + task.id + "/file";
        const ready = task.output ? await (await call(filePath+"-status")).json() : {};
        const result = video(task,ready);
        if (!item[2]) return json(res, frame ? frameResult(result) : result);
        if (searchParams.has("variant") && searchParams.get("variant") !== "video") bad("variant", "仅支持 video。");
        if (!result.content_available) fail(409, "content_unavailable", "视频文件尚未就绪。");
        const file = await call(filePath, null, null, null, req.headers.range);
        if (!file.body || !file.headers.get("content-type")?.startsWith("video/"))
          fail(502, "upstream_error", "工作台未返回视频流。");
        const headers = { "content-type": "video/mp4" };
        for (const name of ["content-length","content-range","accept-ranges"]) {
          if (file.headers.has(name)) headers[name] = file.headers.get(name);
        }
        res.writeHead(file.status, headers);
        return await pipeline(Readable.fromWeb(file.body), res);
      }
      const requestId = frame ? req.headers["idempotency-key"] : undefined;
      if (requestId !== undefined && !/^[\x21-\x7e]{1,200}$/.test(requestId)) bad("Idempotency-Key","幂等键格式有误。");
      const input = frame ? frameDraft(body,state) : draft(body, state, chat, files.length);
      if (files.length) input.images = await uploadImages(files, call);
      const autoSubmit = input.execution === "import";
      const { task } = await (await call("/api/tasks", { ...input, autoSubmit }, requestId,
        autoSubmit ? "api-auto-submit" : undefined)).json();
      if (!task?.id) fail(502, "upstream_error", "请核对工作台队列后再重试。");
      const v = video(task);
      if (frame) return json(res, frameResult(v));
      return chat ? sendChat(res, v, body.stream) : json(res, v);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      const known = Number.isInteger(e.status) && e.status >= 400 && e.status < 600;
      const status = known ? e.status : 502;
      json(res, { error: { message: known ? e.message : "无法读取工作台响应，请检查本地服务和队列。",
        type: status === 401 ? "authentication_error" : status >= 500 ? "api_error" : "invalid_request_error",
        param: known ? e.param ?? null : null, code: known ? e.code : "upstream_error" } }, status);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes("--check");
  const key = check ? randomUUID() : process.env.HF_LOCAL_API_KEY;
  const gateway = createGateway(key);
  gateway.on("error", e => { console.error("无法启动本地兼容示例", e.code); process.exitCode = 1; });
  gateway.listen(18667, "127.0.0.1", async () => {
    const base = "http://127.0.0.1:18667/v1";
    if (!check) return console.log("本地兼容示例已就绪 " + base);
    try {
      const response = await fetch(base + "/models", { headers: { Authorization: "Bearer " + key } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || "读取模型失败。");
      console.log("GET " + base + "/models ->", response.status, result.data.map(m => m.id));
    } catch (e) {
      console.error(e.message);
      process.exitCode = 1;
    } finally {
      gateway.close();
    }
  });
}
