// Only expose explicit diagnostic fields. Never forward raw task objects,
// request bodies, prompts, private paths, signed URLs or account identifiers.
const terminal = new Set(["failed","fail","error","canceled","cancelled","nsfw","rejected","blocked"]);
const labels = {
  canceled:"平台已取消任务。", cancelled:"平台已取消任务。", nsfw:"平台将内容标记为 NSFW。",
  rejected:"平台拒绝了任务。", blocked:"平台拦截了任务。"
};
function clean(value) {
  if(typeof value!=="string") return "";
  const text=value.trim().replace(/[\u0000-\u001f\u007f]+/g," ").replace(/\s+/g," ");
  if(!text || /^[{[<]/.test(text) || /(?:authorization|cookie|bearer|session[_-]?id|token|api[_-]?key|password|prompt|secret|签名地址|提示词原文)\s*[:= ]|(?:^|\s)(?:[a-z]:[\\/]|\/(?:home|users|var|tmp)\/)/i.test(text)) return "";
  return text.replace(/\b(?:https?|file|data):[^\s]+/gi,"[链接已隐藏]")
    .replace(/[^\s@]+@[^\s@]+/g,"[邮箱已隐藏]")
    .replace(/[A-Za-z0-9_=-]{32,}/g,"[标识已隐藏]").slice(0,480);
}
function codeOf(value) {
  if(typeof value!=="string" && !Number.isInteger(value)) return "";
  const code=String(value).trim();
  return /^[a-z0-9][a-z0-9_.:-]{0,63}$/i.test(code) && !/^[a-f0-9-]{24,}$|^(sk-|eyJ)|[a-z0-9]{28,}/i.test(code) ? code : "";
}
function generic(text) {
  return !text || /^(?:.*?[\s，:：])?(?:视频)?生成失败[，,。.！! ]*(?:请(?:稍后)?(?:重试|再试)[。.!！ ]*)?$/i.test(text) ||
    /^(?:任务失败|未知错误|发生错误|请重试|unknown(?: error)?|error|failed|(?:video )?generation failed|something went wrong|internal server error|task failed|job failed)(?:[.。!,，:： ]*(?:please )?(?:try again(?: later)?|retry|请重试))?[.。!！ ]*$/i.test(text);
}

export function generationFailure(data,now=Date.now()) {
  const status=String(data?.status||"").toLowerCase();
  if(!terminal.has(status)) return null;
  const meta=data.meta || {};
  const fields=[meta.fail_reason,meta.failure_reason,data.fail_reason,data.failure_reason,
    data.error,meta.error,data.result?.error,data.results?.error,data.failure,
    meta.error_message,data.error_message,meta.fail_message,data.fail_message,
    meta.reason,data.reason,data.detail,data.message,meta.message];
  const messages=fields.flatMap(f=>[f?.message,f?.detail?.message,f?.reason,f?.description,f?.detail,f])
    .map(clean).filter(Boolean);
  const specific=messages.find(m=>!generic(m));
  const code=[meta.fail_code,meta.failure_code,meta.fail_reason_code,meta.error_code,data.fail_code,
    data.failure_code,data.error_code,...fields.flatMap(f=>[f?.code,f?.error_code,f?.detail?.code]),data.code]
    .map(codeOf).find(Boolean);
  return {stage:"generation",provider_status:status,...(code?{provider_code:code}:{}),
    message:specific || labels[status] || messages[0] || "生成失败，平台未提供具体原因。",
    specific:!!specific || status==="nsfw",checked_at:new Date(now).toISOString()};
}

// The legacy error string can contain arbitrary local process diagnostics.
// Allow known workbench labels only; new remote failures are structured.
export function videoError(task) {
  const info=task.failure;
  if(info?.stage==="generation" && terminal.has(info.provider_status) && task.taskId) {
    const message=clean(info.message);
    const code=codeOf(info.provider_code);
    return {code:"task_failed",message:message || "生成失败，平台未提供具体原因。",
      stage:"generation",provider_status:info.provider_status,...(code?{provider_code:code}:{}),
      specific:!!message && info.specific===true};
  }
  const text=String(task.error||"");
  if(task.taskId && /^[\p{L}\d ._+-]{1,65}生成失败。请重试。$/u.test(text))
    return {code:"task_failed",message:text,stage:"generation",specific:false};
  if(/^已重试 \d+ 次，平台仍繁忙。已停止自动提交。$/.test(text))
    return {code:"task_failed",message:text,stage:"submission"};
  const upload=text.match(/^(图片|视频|音频)(?: \d+\/\d+)? 上传异常（(?:HTTP \d{3}|网络中断或超时)）|^(图片|视频|音频)上传失败 HTTP \d{3}/);
  if(upload) return {code:"task_failed",message:upload[0],stage:"upload"};
  return {code:"task_failed",message:"任务失败，请在本机工作台查看详情。"};
}
