import test from "node:test";
import assert from "node:assert/strict";
import { applyQuotaResponse, quotaMap } from "../account-quota.mjs";
import { accountMarkup, quotaValue } from "../public/account-panel.js";

test("imported balances preserve zero and ignore missing or invalid values", () => {
  assert.deepEqual(quotaMap({ a: "0", b: 3, c: null, d: "", e: false, f: -1, g: 1.2 }), { a: 0, b: 3 });
});

test("a successful query replaces the snapshot and removes unreported models", () => {
  const account = { freeGensMap: { old: 8 }, quotaError: "刷新失败" };
  applyQuotaResponse(account, { items: [
    { job_set_type: " cameo ", counter: 0 },
    { job_set_type: "happy_wan", counter: "3" },
    { job_set_type: "unknown" },
  ] });
  assert.deepEqual(account.freeGensMap, { cameo: 0, happy_wan: 3 });
  assert.equal(account.quotaError, "");
  assert.ok(Number.isFinite(Date.parse(account.freeCheckedAt)));
  assert.match(quotaValue(account, "cameo"), />0<small>次/);
  assert.match(quotaValue(account, "old"), /未提供/);
  applyQuotaResponse(account, { items: [] });
  assert.deepEqual(account.freeGensMap, {});
  assert.match(quotaValue(account, "happy_wan"), /未提供/);
});

test("a failed or malformed lookup leaves the last successful snapshot intact", () => {
  const account = { freeGensMap: { cameo: 3 }, freeCheckedAt: "导入预置" };
  for (const data of [null, {}, { items: [null, { job_set_type: "cameo", counter: null }] }]) {
    assert.throws(() => applyQuotaResponse(account, data));
    assert.deepEqual(account, { freeGensMap: { cameo: 3 }, freeCheckedAt: "导入预置" });
  }
});

test("unknown, pending, loading and explicitly empty balances are distinct", () => {
  assert.match(quotaValue({}, "model"), /待查询/);
  assert.match(quotaValue({ checking: true }, "model"), /查询中/);
  assert.match(quotaValue({ lastError: "offline" }, "model"), /未知/);
  assert.match(quotaValue({ freeGensMap: {} }, "model"), /未提供/);
  assert.match(quotaValue({ freeGensMap: { model: 0 } }, "model"), /depleted/);
  assert.match(quotaValue({ freeGensMap: { cameo: 1 } }, "magi_2_5"), />0<small>次/);
  assert.match(quotaValue({ freeGensMap: null }, "magi_2_5"), /待查询/);
});

test("details show extra models including zero, legacy timestamps and escaped text", () => {
  const data = {
    id: "sample", email: "sample@example.com", name: "<img>.json", status: "ok",
    freeGensMap: { cameo: 1, "<new_model>": 0 }, freeCheckedAt: "2026/9/1 01:02:03",
    session_id: "never-render-this", cookies: [{ value: "private-cookie" }],
  };
  const markup = accountMarkup(data, { cameo: { label: "Cameo" } }, (str) => String(str).replaceAll("<", "&lt;"), true);
  assert.match(markup, /2026-09-01 01:02:03/);
  assert.match(markup, /其他模型（1）/);
  assert.match(markup, /&lt;new_model>/);
  assert.match(markup, /depleted/);
  assert.doesNotMatch(markup, /<img>|<new_model>|never-render-this|private-cookie/);
});
