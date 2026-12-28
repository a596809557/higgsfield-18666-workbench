// Model definitions and request shapes adapted from the user-provided v46 project.
// Existing models stay in server.mjs so historical tasks remain readable.
export const EXTRA_MODELS = {
  animation_studio_video: {
    label: "Anime Studio",
    fnfPath: "animation_studio_video",
    resolutions: ["480P", "1080P"],
    minDuration: 3,
    maxDuration: 45,
    free: { resolutions: ["480P", "1080P"], maxDuration: 45 },
  },
  hf_mult_motion_control: {
    label: "Higgsfield Genjutsu",
    fnfPath: "hf_mult_motion_control",
    resolutions: ["480P", "720P"],
    minDuration: 4,
    maxDuration: 30,
    free: { resolutions: ["480P", "720P"], maxDuration: 30 },
  },
  muse_image_2_0: {
    label: "Muse Image 2.0",
    fnfPath: "muse_image_2_0",
    output: "image",
    resolutions: ["1K", "2K"],
    minDuration: 0,
    maxDuration: 0,
    free: { resolutions: ["1K", "2K"], maxDuration: 0 },
  },
};

const MUSE_IMAGE_SIZES = {
  "1k": { "9:16":[768,1360], "16:9":[1360,768], "1:1":[1024,1024],
    "4:3":[1184,880], "3:4":[880,1184], "21:9":[1568,672] },
  "2k": { "9:16":[1536,2736], "16:9":[2736,1536], "1:1":[2048,2048],
    "4:3":[2368,1776], "3:4":[1776,2368], "21:9":[3136,1344] },
};

export function buildExtraPayload(task, prompt, medias) {
  const ratio = String(task.ratio || "9:16");
  const spec = EXTRA_MODELS[task.model];
  if (!spec) throw new Error("不支持的扩展模型：" + task.model);
  const requested = String(task.resolution || spec.resolutions[0]).toUpperCase();
  if (!spec.resolutions.includes(requested)) throw new Error("模型分辨率不支持：" + requested);
  const resolution = requested.toLowerCase();
  const images = (medias || []).filter(item => item?.role === "image");
  const videos = (medias || []).filter(item => item?.role === "video");
  if (task.model === "animation_studio_video") {
    if (images.length > 10 || videos.length || (medias || []).some(item => item?.role === "audio"))
      throw new Error("Anime Studio 最多支持 10 张参考图，不支持视频或音频素材");
    const params = {
      prompt, aspect_ratio:ratio, resolution, duration:Number(task.duration || 5),
      batch_size:1, medias:images.map(item => ({ role:"reference", data:item.data })),
    };
    for (const [name, value] of [["style",task.animeStyle],["palette",task.animePalette],
      ["tempo",task.animeTempo],["direction",task.animeDirection],["language",task.animeLanguage]]) {
      const text = String(value || "").trim();
      if (!text || text === "auto") continue;
      params[name] = name === "style" ? {source:"higgsfield",id:text} : text;
    }
    const fps = Number(task.animeFps || 0);
    if (Number.isInteger(fps) && [8,12,16,24].includes(fps)) params.fps = fps;
    return {path:spec.fnfPath,payload:{params}};
  }
  if (task.model === "hf_mult_motion_control") {
    const replace = task.genjutsuMode === "replace";
    if (videos.length !== 1 || images.length < 1 || images.length > (replace ? 10 : 30) ||
      (medias || []).some(item => item?.role === "audio"))
      throw new Error("Genjutsu 需要 1 个参考视频和 1–" + (replace ? 10 : 30) + " 张参考图，不支持音频素材");
    if (replace && !String(prompt || "").trim()) throw new Error("物体替换需要提示词");
    const compact = (item, role) => {
      const id = String(item.data?.id || "");
      if (!id) throw new Error("参考素材缺少已上传的媒体 ID");
      return {role,data:{id,type:String(item.data?.type || (role === "video" ? "video_input" : "media_input"))}};
    };
    const params = {resolution,batch_size:1,
      medias:[...images.map(item=>compact(item,"image")),...videos.map(item=>compact(item,"video"))]};
    if (String(prompt || "").trim()) params.prompt=String(prompt).trim();
    return {path:replace ? "ai_influencer_replace_object" : spec.fnfPath,
      payload:{params,use_unlim:false}};
  }
  if (videos.length || (medias || []).some(item => item?.role === "audio") || images.length > 10)
    throw new Error("Muse Image 只支持 0–10 张参考图");
  const dimensions = MUSE_IMAGE_SIZES[resolution]?.[ratio];
  if (!dimensions) throw new Error("Muse Image 不支持该比例或分辨率");
  const imageMedias = images.map(item => {
    const id = String(item.data?.id || "");
    if (!id) throw new Error("参考图缺少已上传的媒体 ID");
    return {role:"image",data:{id,type:String(item.data?.type || "media_input")}};
  });
  return {path:spec.fnfPath,payload:{params:{
    prompt:String(prompt || "").trim(),width:dimensions[0],height:dimensions[1],
    aspect_ratio:ratio,resolution,batch_size:1,
    ...(imageMedias.length ? {medias:imageMedias} : {}),
  },use_unlim:false}};
}

export function isImageTask(task) {
  return task?.model === "muse_image_2_0";
}

export function outputFileType(bytes, task) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (!isImageTask(task)) return bytes.toString("ascii",4,8) === "ftyp"
    ? {extension:"mp4",contentType:"video/mp4"} : null;
  if (bytes.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")))
    return {extension:"png",contentType:"image/png"};
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return {extension:"jpg",contentType:"image/jpeg"};
  if (bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP")
    return {extension:"webp",contentType:"image/webp"};
  return null;
}
