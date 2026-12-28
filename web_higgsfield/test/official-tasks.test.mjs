import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createWebSync, readCounters } from "../web-quota.mjs";
import { officialTasks, modelArgs } from "../official-tasks.mjs";
import { accountMarkup } from "../public/account-panel.js";

const account = { id: "official:10203040-1234-4321-8210-000000000000", email: "me@example.com", source: "official" };
const makeTask = () => ({
  id: "task1", execution: "credits", accountId: account.id, accountEmail: account.email,
  prompt: "Clear blue sky", ratio: "16:9", model: "kling_4_5_preview", resolution: "480P", duration: "5",
  images: [], videos: [], audios: [], klingMode: "frames",
});
const url = "https://fnf-api-gw.higgsfield.ai/fnf/user/free-gens/v2";
const response = (source = url) => ({
  url: () => source, ok: () => true, request: () => ({ method: () => "GET" }),
  json: async () => ({ items: [{ job_set_type: "cameo", counter: 3 }, { job_set_type: "happy_wan", counter: 0 }], other: "never copy" }),
});

test("only website counter responses are read, including zero", async () => {
  let read = false;
  for (const path of ["https://example.com/fnf/user/free-gens/v2", url + "/other", "https://higgsfield.ai/login", "https://fnf-api-gw.higgsfield.ai/fnf/user"]) {
    assert.equal(await readCounters({ ...response(path), json: () => { read = true; } }), undefined);
  }
  assert.equal(read, false);
  const snapshot = await readCounters(response(url + "?v=2"));
  assert.deepEqual(snapshot.freeGensMap, { cameo: 3, happy_wan: 0 });
  assert.ok(snapshot.freeCheckedAt);
  assert.doesNotMatch(JSON.stringify(snapshot), /never copy/);
  const markup = accountMarkup({ ...account, ...snapshot }, { cameo: { label: "Cameo" }, happy_wan: { label: "Happy Wan" } }, String, true);
  assert.match(markup, /3<small>次/);
  assert.match(markup, /0<small>次/);
});

function fakeBrowser(email) {
  const context = new EventEmitter();
  context.pages = () => [];
  context.newPage = async () => {
    const page = new EventEmitter();
    page.goto = async (next) => {
      page.url = () => next;
      page.emit("response", response());
      await new Promise((resolve) => setImmediate(resolve));
    };
    page.bringToFront = page.close = async () => {};
    page.isClosed = () => false;
    page.getByRole = () => ({ allTextContents: async () => [email] });
    return page;
  };
  return context;
}

test("same-account website data is synced and a different login cannot overwrite it", async () => {
  const history = [];
  for (const email of [account.email, "other@example.com"]) {
    const service = createWebSync(async (_, data) => history.push(data), async () => fakeBrowser(email));
    if (email === account.email) await service.start(account);
    else await assert.rejects(() => service.start(account), /不一致/);
    assert.equal(service.status(account.id).webSyncing, false);
  }
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].freeGensMap, { cameo: 3, happy_wan: 0 });
});

test("web-only models are not sent through a substitute paid model", () => {
  for (const model of ["seedance_2_6", "seedance_2_6_flash", "cameo"]) {
    assert.throws(() => modelArgs({ ...makeTask(), model }), /官网确认/);
  }
});

function fixture() {
  const calls = [];
  let price = 5;
  const run = async (id, args) => {
    assert.equal(id, account.id);
    calls.push(args);
    if (args[0] === "account") return { email: account.email, credits: 10 };
    if (args[0] === "upload") return { id: "upload-id" };
    if (args[1] === "cost") return { credits: price };
    if (args[1] === "create") return { jobs: [{ id: "job-123" }] };
    if (args[1] === "get") return { status: "completed", result_url: "https://example.com/video.mp4" };
    throw new Error("unexpected call");
  };
  const jobs = officialTasks((id) => id === "asset" ? { kind: "image", asset: { path: "/example/img.jpg" } } : null, run);
  return { jobs, calls, setPrice(value) { price = value; } };
}

test("a paid task requires one explicit approval and a matching fresh price", async () => {
  const { jobs, calls, setPrice } = fixture();
  const task = makeTask();
  const q = await jobs.quote(task);
  assert.throws(() => jobs.approve(task, "bad approval"), /确认/);
  await assert.rejects(() => jobs.submit(task), /授权已失效/);
  jobs.approve(task, q.token);
  assert.throws(() => jobs.approve(task, q.token), /确认/);
  setPrice(6);
  await assert.rejects(() => jobs.submit(task), /价格已变化/);
  assert.equal(calls.some((a) => a[1] === "create"), false);
  setPrice(11);
  jobs.approve(task, (await jobs.quote(task)).token);
  await assert.rejects(() => jobs.submit(task), /积分不足/);
});

test("media, quote, one submission and polling use the chosen authorized account", async () => {
  const { jobs, calls } = fixture();
  const task = { ...makeTask(), images: ["asset"] };
  const q = await jobs.quote(task);
  assert.equal(q.credits, 5);
  jobs.approve(task, q.token);
  assert.equal(await jobs.submit(task), "job-123");
  await assert.rejects(() => jobs.submit(task));
  const submits = calls.filter((a) => a[0] === "generate" && a[1] === "create");
  assert.equal(submits.length, 1);
  assert.ok(submits[0].includes("--start-image"));
  assert.ok(submits[0].includes("upload-id"));
  assert.deepEqual(submits[0].slice(2), calls.find((a) => a[1] === "cost").slice(2));
  assert.equal((await jobs.get(account.id, "job-123")).results.raw.url, "https://example.com/video.mp4");
});
