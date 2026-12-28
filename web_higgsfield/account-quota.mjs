// An omitted model has no reported balance. Only a numeric counter can mean zero.
export function quotaMap(source) {
  const entries = Array.isArray(source)
    ? source.map((item) => [item?.job_set_type, item?.counter])
    : Object.entries(source ?? {});
  const counts = new Map();
  for (const [key, value] of entries) {
    if (typeof key !== "string" || !key.trim()) continue;
    if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value.trim()))) continue;
    const count = Number(value);
    if (Number.isSafeInteger(count) && count >= 0) counts.set(key.trim(), count);
  }
  return Object.fromEntries(counts);
}

export function applyQuotaResponse(account, data) {
  if (!Array.isArray(data?.items)) throw new Error("缺少额度列表");
  const next = quotaMap(data.items);
  if (data.items.length && !Object.keys(next).length) throw new Error("无法识别额度列表");
  account.freeGensMap = next;
  account.freeCheckedAt = new Date().toISOString();
  account.quotaError = "";
}
