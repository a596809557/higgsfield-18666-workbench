// FRAME clients use raw bytes and X-File-Name, then reference mediaId in a JSON task.
const limit = 100 * 1024 * 1024;
const types = {
  "image/png":"png", "image/jpeg":"jpg", "image/jpg":"jpg", "image/webp":"webp",
  "image/bmp":"bmp", "image/x-ms-bmp":"bmp",
  "audio/mpeg":"mp3", "audio/mp3":"mp3", "audio/wav":"wav", "audio/x-wav":"wav",
  "audio/mp4":"m4a", "audio/x-m4a":"m4a", "audio/aac":"aac", "audio/x-aac":"aac",
  "audio/flac":"flac", "audio/x-flac":"flac", "audio/ogg":"ogg",
  "video/mp4":"mp4", "video/quicktime":"mov", "video/x-msvideo":"avi", "video/avi":"avi",
  "video/webm":"webm", "video/x-matroska":"mkv",
};
const limits = {
  kling_4_5_preview: [10,0,0], muse_video_2_0: [20,5,5], seedance_2_6: [30,10,10],
  seedance_2_6_flash: [10,5,5], cameo: [10,1,0], happy_wan: [10,5,5],
  animation_studio_video: [10,0,0], hf_mult_motion_control: [30,1,0],
  magi_2_5: [50,10,10],
};
export { limits as mediaLimits };
const kinds = ["image", "video", "audio"];
function reject(param, message, status = 400, code = "invalid_parameter") {
  throw Object.assign(new Error(message), { status, code, param });
}
const tooLarge = () => reject("file", "参考素材单文件最大 100 MiB。", 413, "body_too_large");
const mimeType = value => String(value || "").split(";")[0].trim().toLowerCase();

function fileInfo(name, type, data, length = data.length) {
  if (!length) reject("file", "参考素材为空。");
  if (length > limit) tooLarge();
  const clean = String(name || "").split(/[/\\]/).pop().replace(/[<>:"|?*\x00-\x1F]/g, "_").trim();
  const ext = clean.match(/\.([a-zA-Z0-9]+)$/)?.[1].toLowerCase();
  if (!type || type === "application/octet-stream") {
    type = Object.keys(types).find(t => types[t] === (ext === "jpeg" ? "jpg" : ext));
  }
  if (!Object.hasOwn(types,type)) reject("file","不支持此素材类型，请使用工作台支持的图片、音频或视频。",415,"unsupported_media_type");
  const suffix = types[type];
  const sig = data.subarray(0,12).toString("latin1");
  const valid = {
    png: sig.startsWith("\x89PNG\r\n\x1a\n"), jpg: sig.startsWith("\xff\xd8\xff"),
    webp: sig.startsWith("RIFF") && sig.endsWith("WEBP"), bmp: sig.startsWith("BM"),
    mp4: sig.slice(4,8) === "ftyp", m4a: sig.slice(4,8) === "ftyp",
    mov: ["ftyp","moov","mdat","wide","free"].includes(sig.slice(4,8)),
    mkv: sig.startsWith("\x1a\x45\xdf\xa3"), webm: sig.startsWith("\x1a\x45\xdf\xa3"),
    avi: sig.startsWith("RIFF") && sig.endsWith("AVI "),
    mp3: sig.startsWith("ID3") || (data[0] === 255 && (data[1] & 224) === 224),
    aac: sig.startsWith("ID3") || sig.startsWith("ADIF") || (data[0] === 255 && (data[1] & 240) === 240),
    wav: (sig.startsWith("RIFF") || sig.startsWith("RF64")) && sig.endsWith("WAVE"),
    flac: sig.startsWith("fLaC"), ogg: sig.startsWith("OggS"),
  };
  if (!valid[suffix]) reject("file","文件头与素材类型不符，请检查文件格式。",415,"unsupported_media_type");
  const stem = Array.from(clean.replace(/\.[^.]*$/, "") || "reference").slice(0,85).join("");
  return { name: stem + "." + (ext === "jpeg" && suffix === "jpg" ? "jpeg" : suffix), type, kind: type.split("/")[0] };
}


export async function uploadImages(files, call) {
  // Validate every part before storing any file; the workbench returns one ID per part, in order.
  const form = new FormData();
  form.append("kind","image");
  for (const file of files) {
    const head = Buffer.from(await file.slice(0,12).arrayBuffer());
    const info = fileInfo(file.name, mimeType(file.type), head, file.size);
    if (info.kind !== "image")
      reject("input_reference", "仅支持图片文件。", 415, "unsupported_media_type");
    form.append("files",file,info.name);
  }
  const { added } = await (await call("/api/assets/upload",form)).json();
  if (!Array.isArray(added) || added.length !== files.length ||
      added.some(a => a?.kind !== "image" || typeof a.id !== "string" || !a.id) ||
      new Set(added.map(a => a.id)).size !== files.length)
    reject("input_reference","工作台未完整保存图片，未创建任务。",502,"upstream_error");
  return added.map(a => a.id);
}

export async function uploadReference(req, call) {
  const contentType = req.headers["content-type"] || "";
  const multipart = mimeType(contentType) === "multipart/form-data";
  const budget = limit + (multipart ? 65536 : 0);
  if (Number(req.headers["content-length"]) > budget) tooLarge();
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    if ((length += chunk.length) > budget) tooLarge();
    chunks.push(chunk);
  }
  let data = Buffer.concat(chunks, length), name, type = mimeType(contentType);
  if (multipart) {
    let fields;
    try { fields = await new Response(data,{headers:{"content-type":contentType}}).formData(); }
    catch { reject("file","无法解析上传表单。"); }
    const files = [...fields.values()].filter(v => typeof v !== "string");
    if (files.length !== 1) reject("file","每次请求只上传一个参考文件。");
    name = files[0].name;
    type = mimeType(files[0].type);
    data = Buffer.from(await files[0].arrayBuffer());
  } else {
    try { name = decodeURIComponent(req.headers["x-file-name"] || ""); }
    catch { reject("X-File-Name","文件名编码有误。"); }
  }
  const info = fileInfo(name,type,data);
  const form = new FormData();
  form.append("kind",info.kind);
  form.append("files",new Blob([data], {type:info.type}),info.name);
  const result = await (await call("/api/assets/upload",form)).json();
  const asset = result.added?.[0];
  if (!asset?.id || asset.kind !== info.kind) reject("file","工作台未保存该素材。",502,"upstream_error");
  return { mediaId: asset.id, id: asset.id, kind: asset.kind, name: asset.name, size: data.length };
}

export function frameDraft(body, state) {
  const fields = ["model","prompt","duration","ratio","resolution","media","queue","optimize_prompt","genjutsu_mode"];
  for (const key of Object.keys(body)) if (!fields.includes(key)) reject(key,"不支持的 FRAME 参数。");
  const { model, prompt, media = [], duration = 4, ratio = "16:9" } = body;
  if (typeof model !== "string" || !Object.hasOwn(limits,model) || !Object.hasOwn(state.models,model))
    reject("model","请在插件中刷新模型并选择工作台支持的模型。",404,"model_not_found");
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 32000) reject("prompt","请输入 1 至 32000 个字符。");
  const spec = state.models[model];
  if (!["9:16","16:9","1:1","3:4","4:3","21:9"].includes(ratio)) reject("ratio","不支持该比例。");
  if (!["number","string"].includes(typeof duration) || !/^[1-9]\d?$/.test(String(duration)) ||
      Number(duration)<spec.minDuration || Number(duration)>spec.maxDuration)
    reject("duration",spec.label+" 的时长范围为 "+spec.minDuration+"–"+spec.maxDuration+" 秒。");
  const value = body.resolution ?? spec.resolutions[0];
  const resolution = String(value).replace(/p$/i,"")+"P";
  if (!["number","string"].includes(typeof value) || !spec.resolutions.includes(resolution))
    reject("resolution",spec.label+" 支持 "+spec.resolutions.join("、")+"，请调整插件分辨率。");
  for (const k of ["queue","optimize_prompt"]) {
    if (body[k] !== undefined && typeof body[k] !== "boolean") reject(k,"需要布尔值。");
  }
  const maxMedia = model === "magi_2_5" ? 70 : 50;
  if (!Array.isArray(media) || media.length > maxMedia)
    reject("media","media 必须是本机素材 ID 数组，最多 " + maxMedia + " 项。");
  const groups = { image:[], video:[], audio:[] };
  const known = new Map(kinds.flatMap(kind => state.assets[kind].map(asset => [asset.id,kind])));
  for (const id of media) {
    const kind = known.get(id);
    if (!kind || typeof id !== "string") reject("media","参考素材不存在或已删除，请重新上传。");
    groups[kind].push(id);
  }
  for (const [i, label] of ["图片","视频","音频"].entries()) {
    const max = limits[model][i];
    if (groups[kinds[i]].length > max)
      reject("media",spec.label+(max ? " 最多允许 "+max+" 个"+label+"素材。" : " 不支持"+label+"参考素材。"));
  }
  if (model === "cameo" && !groups.image.length) reject("media","Cameo 至少需要一张图片。");
  if (model === "hf_mult_motion_control" &&
      (groups.video.length !== 1 || !groups.image.length || (body.genjutsu_mode === "replace" && groups.image.length > 10)))
    reject("media","Genjutsu 需要 1 个参考视频和 1–30 张参考图；物体替换最多 10 张图。");
  return { model, prompt:prompt.trim(), duration:String(duration), ratio, resolution,
    images:groups.image, videos:groups.video, audios:groups.audio, execution:"import",
    genjutsuMode:body.genjutsu_mode === "replace" ? "replace" : "motion",
    klingMode:model === "kling_4_5_preview" && groups.image.length > 2 ? "reference" : "frames" };
}

export function frameResult(v) {
  const unavailable = v.status === "completed" && !v.content_available;
  const status = unavailable ? "failed" : v.requires_action ? "awaiting_confirmation" : v.status;
  return { task_id:v.id, id:v.id, status, model:v.model, progress:v.progress, requires_action:v.requires_action,
    content_available:v.content_available, message:v.requires_action ? "请在 18666 工作台核对并提交任务。" : undefined,
    error:unavailable ? "官网手动完成的任务请到官网取回视频。" : v.error?.message,
    error_detail:!unavailable && v.error ? v.error : undefined };
}
