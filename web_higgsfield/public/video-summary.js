// A Firefox sync, official login and file import can refer to the same account.
// Use one complete snapshot so a previously reported model can't reappear.
function snapshotTime(account) {
  if (!account.freeGensMap) return -Infinity;
  const time = Date.parse(account.freeCheckedAt);
  return Number.isFinite(time) ? time : 0;
}

const quotaKeys = {
  seedance_2_6: ["seedance_2_6", "seedance_2_6_flash"],
  seedance_2_6_flash: ["seedance_2_6", "seedance_2_6_flash"],
  hf_mult_motion_control: ["hf_mult_motion_control", "ai_influencer_motion_control",
    "ai_influencer_replace_object"],
};

function modelQuota(account, key) {
  const values = (quotaKeys[key] || [key])
    .map(alias => account.freeGensMap?.[alias])
    .filter(n => Number.isSafeInteger(n) && n >= 0);
  if (values.length) return Math.max(...values);
  return key === "magi_2_5" && account.freeGensMap ? 0 : null;
}

function quotaPool(key) {
  return key === "seedance_2_6_flash" ? "seedance_2_6" : key;
}

export function summarizeVideoQuotas(accounts, keys) {
  const latest = new Map();
  for (const account of accounts) {
    const email = account.email?.trim().toLowerCase();
    const identity = email ? "email:" + email : account.id ? "id:" + account.id : account;
    const previous = latest.get(identity);
    if (!previous || snapshotTime(account) > snapshotTime(previous)) latest.set(identity, account);
  }

  const models = keys.map(key => ({ key, remaining: null, reported: 0 }));
  let total = null;
  let covered = 0;
  let saved = 0;
  for (const account of latest.values()) {
    let reported = false;
    const pools = new Map();
    for (const model of models) {
      const n = modelQuota(account, model.key);
      if (n == null) continue;
      reported = true;
      model.remaining = (model.remaining ?? 0) + n;
      model.reported++;
      const pool = quotaPool(model.key);
      pools.set(pool, Math.max(pools.get(pool) ?? 0, n));
    }
    for (const n of pools.values()) total = (total ?? 0) + n;
    if (reported) {
      covered++;
      if (account.status === "invalid" || account.lastError || account.quotaError ||
          account.webSync?.error || account.freeCheckedAt === "导入预置") saved++;
    }
  }
  return { total, models, covered, saved, count: latest.size };
}

export function createVideoSummary(specs) {
  const total = document.getElementById("videoTotal");
  const coverage = document.getElementById("quotaCoverage");
  const list = document.getElementById("videoModels");
  const note = document.getElementById("quotaNote");
  const keys = Object.keys(specs);
  const cells = keys.map(key => {
    const group = document.createElement("div");
    group.dataset.model = key;
    const label = document.createElement("dt");
    label.textContent = specs[key].label;
    const count = document.createElement("dd");
    group.append(label, count);
    list.append(group);
    return count;
  });

  function display(node, value, unknown) {
    node.className = value == null ? "unreported" : value > 0 ? "available" : "depleted";
    node.textContent = value == null ? unknown : value.toLocaleString("zh-CN");
    if (value != null) {
      const unit = document.createElement("small");
      unit.textContent = "次";
      node.append(unit);
    }
  }

  let last = "";
  return function render(accounts) {
    const summary = summarizeVideoQuotas(accounts, keys);
    const signature = JSON.stringify(summary);
    if (signature === last) return;
    last = signature;
    const { models, count, covered, saved } = summary;
    display(total, summary.total, "—");
    coverage.textContent = !count ? "暂无账号" : covered === count ? count + " 个账号"
      : "已统计 " + covered + "/" + count + " 个账号";
    const messages = [];
    if (!count) messages.push("请前往「账号与额度」添加账号。");
    else if (covered < count) messages.push((count - covered) + " 个账号暂无视频额度数据，暂未计入。");
    if (saved) messages.push(saved + " 个账号使用已保存的额度，请在「账号与额度」核对。");
    if (keys.includes("seedance_2_6") && keys.includes("seedance_2_6_flash"))
      messages.push("Seedance 标准版与 Flash 共用次数，总计只计算一次。");
    models.forEach(({ remaining, reported }, index) => {
      const cell = cells[index];
      display(cell, remaining, covered ? "未提供" : "—");
      cell.parentElement.title = reported + " / " + count + " 个账号提供了该模型的剩余次数";
      if (reported && reported < covered) {
        const partial = document.createElement("small");
        partial.className = "quota-partial";
        partial.textContent = reported + "/" + covered + " 账号";
        cell.append(partial);
      }
    });
    note.textContent = messages.join(" ");
    note.hidden = !messages.length;
  };
}
