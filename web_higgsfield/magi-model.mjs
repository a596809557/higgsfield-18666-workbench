// Magi 2.5's default generation request, based on the site's current form payload.
export const MAGI_MODEL = {
  label: "Magi 2.5",
  fnfPath: "magi_2_5",
  resolutions: ["1080P"],
  minDuration: 4,
  maxDuration: 30,
  free: { resolutions: ["1080P"], maxDuration: 30 },
};

const ratios = new Set(["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]);
const limits = { image: 50, video: 10, audio: 10 };

export function buildMagiPayload(task, prompt, medias = []) {
  const ratio = String(task.ratio || "16:9");
  if (!ratios.has(ratio)) throw new Error("Magi 2.5 不支持该画面比例");
  if (String(task.resolution || "1080P").toLowerCase() !== "1080p")
    throw new Error("Magi 2.5 仅支持 1080P");
  const duration = Number(task.duration || 5);
  if (!Number.isInteger(duration) || duration < 4 || duration > 30)
    throw new Error("Magi 2.5 时长需为 4–30 秒");
  if (!String(prompt || "").trim()) throw new Error("Magi 2.5 需要提示词");
  const counts = { image: 0, video: 0, audio: 0 };
  for (const item of medias) {
    if (!Object.hasOwn(counts, item?.role) || !item?.data?.id)
      throw new Error("Magi 2.5 素材类型或媒体 ID 无效");
    counts[item.role]++;
  }
  if (medias.length > 70 || Object.keys(counts).some(kind => counts[kind] > limits[kind]))
    throw new Error("Magi 2.5 参考素材超出数量限制");
  return {
    params: {
      prompt: String(prompt).trim(),
      medias,
      resolution: "1080p",
      generate_audio: true,
      batch_size: 1,
      model: "default",
      duration,
      aspect_ratio: ratio,
    },
  };
}
