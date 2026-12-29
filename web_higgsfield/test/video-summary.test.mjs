import test from "node:test";
import assert from "node:assert/strict";
import { summarizeVideoQuotas } from "../public/video-summary.js";

const models = ["kling_4_5_preview", "muse_video_2_0", "seedance_2_6", "seedance_2_6_flash", "cameo", "happy_wan"];
const sample = {
  kling_4_5_preview: 2, muse_video_2_0: 2, seedance_2_6: 1, seedance_2_6_flash: 1,
  cameo: 3, muse_image_2_0: 5, other: 90,
};
const summarize = rows => summarizeVideoQuotas(rows, models);

test("sums only task video counters across file, Firefox and official accounts", () => {
  const rows = [
    { id: "file1", credits: 10, dailyCredits: 20, seconds: 150, freeGensMap: sample },
    { id: "ff1", source: "firefox", freeGensMap: sample },
    { id: "auth1", source: "official", credits: 80, freeGensMap: null },
  ];
  const before = structuredClone(rows);
  const current = summarize(rows);
  assert.deepEqual(current.models.map(m => m.remaining), [4, 4, 2, 2, 6, null]);
  assert.equal(current.total, 16);
  assert.equal(current.count, 3);
  assert.equal(current.covered, 2);
  assert.deepEqual(rows, before);
  rows[2].freeGensMap = { cameo: 1, happy_wan: 0 };
  const refreshed = summarize(rows);
  assert.equal(refreshed.total, 17);
  assert.equal(refreshed.covered, 3);
  assert.equal(refreshed.models[5].remaining, 0);
  assert.equal(refreshed.models[5].reported, 1);
  assert.equal(summarize(rows.slice(2)).total, 1);
});

test("shared Seedance and Genjutsu aliases display once per model and count once overall", () => {
  const result = summarizeVideoQuotas([{
    id:"a", freeGensMap:{
      seedance_2_6:1, seedance_2_6_flash:2,
      ai_influencer_replace_object:3,
    },
  }], ["seedance_2_6","seedance_2_6_flash","hf_mult_motion_control"]);
  assert.deepEqual(result.models.map(m => m.remaining), [2,2,3]);
  assert.equal(result.total, 5);
});

test("empty accounts, missing data, explicit zero and invalid counters stay distinct", () => {
  assert.equal(summarize([]).total, null);
  const unknown = summarize([{ freeGensMap: { cameo: -1, happy_wan: false, seedance_2_6: 0.5, muse_video_2_0: "2" } }]);
  assert.equal(unknown.covered, 0);
  assert.equal(unknown.total, null);
  const empty = summarize([{ id: "empty", freeGensMap: { cameo: 0 } }]);
  assert.equal(empty.covered, 1);
  assert.equal(empty.total, 0);
  assert.equal(empty.models[4].remaining, 0);
  assert.equal(empty.models[0].remaining, null);
});

test("duplicate emails use the latest full snapshot once regardless of source order", () => {
  const rows = [
    { email: " User@example.com ", id: "file", freeGensMap: sample, freeCheckedAt: "导入预置" },
    { email: "user@example.com", id: "auth", source: "official", freeGensMap: null },
    { email: "USER@example.com", id: "old", source: "official", freeGensMap: { cameo: 7, happy_wan: 11 }, freeCheckedAt: "2026-11-20T08:30:00Z" },
    { email: "user@example.com", id: "new", source: "firefox", freeGensMap: { cameo: 0 }, freeCheckedAt: "2026-11-21T08:30:00Z" },
  ];
  const summary = summarize(rows);
  assert.equal(summary.count, 1);
  assert.equal(summary.total, 0);
  assert.equal(summary.saved, 0);
  assert.equal(summary.models[5].remaining, null);
  assert.deepEqual(summarize([...rows].reverse()), summary);
});

test("distinct accounts without emails count separately and old balances are flagged", () => {
  const result = summarize([
    { id: "a", email: "", freeGensMap: { cameo: 2 }, quotaError: "offline" },
    { id: "b", email: "", freeGensMap: { cameo: 1 }, status: "invalid" },
    { id: "c", email: "", freeGensMap: null, lastError: "offline" },
  ]);
  assert.equal(result.count, 3);
  assert.equal(result.covered, 2);
  assert.equal(result.total, 3);
  assert.equal(result.saved, 2);
});

test("Magi 2.5 counts new quotas and treats older known snapshots without the key as zero", () => {
  const rows = [
    { id: "new1", freeGensMap: { magi_2_5: 2 } },
    { id: "new2", freeGensMap: { magi_2_5: 2 } },
    { id: "old", freeGensMap: { cameo: 1 } },
    { id: "unknown", freeGensMap: null },
  ];
  const result = summarizeVideoQuotas(rows, ["magi_2_5"]);
  assert.equal(result.total, 4);
  assert.equal(result.models[0].remaining, 4);
  assert.equal(result.models[0].reported, 3);
  assert.equal(result.covered, 3);
});
