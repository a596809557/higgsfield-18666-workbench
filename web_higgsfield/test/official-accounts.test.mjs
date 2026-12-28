import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { officialAccounts } from "../official-accounts.mjs";
import { accountSummary, isOfficialId, LoginError, runCli } from "../official-cli.mjs";
import { accountMarkup } from "../public/account-panel.js";

const sample = { email: "Owner@Example.com", credits: 0, subscription_plan_type: "free", access_token: "secret-sample" };
async function setup(t, run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hf-official-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, service: await officialAccounts(dir, run) };
}
async function until(service, phase) {
  for (let i = 0; i < 100; i++) {
    const status = service.state();
    if (status.phase === phase) return status;
    await delay(10);
  }
  assert.fail(`Expected ${phase}, got ${JSON.stringify(service.state())}`);
}

test("CLI response only supplies an email, a plan, and a numeric balance", () => {
  assert.deepEqual(accountSummary(sample), { email: "owner@example.com", plan: "free", credits: 0 });
  assert.equal(accountSummary({ data: { email: sample.email, credits: "12.5" } }).credits, 12.5);
  assert.equal(accountSummary({ email: sample.email, credits: "" }).credits, null);
  assert.throws(() => accountSummary({ credits: 20 }), LoginError);
  assert.equal(isOfficialId("official:../../not-an-id"), false);
});

test("login, reload, refresh, reauthorization, and unlink preserve safe metadata only", async (t) => {
  let result = sample;
  const calls = [];
  const run = async (id, args) => {
    assert.ok(isOfficialId(id));
    calls.push(args.join(" "));
    if (args[0] === "account") return result;
  };
  const { dir, service } = await setup(t, run);
  service.start();
  service.start();
  assert.equal(service.state().phase, "waiting");
  await until(service, "connected");
  assert.deepEqual(calls, ["auth login", "account status --json"]);
  const saved = await readFile(path.join(dir, "official-accounts.json"), "utf8");
  assert.doesNotMatch(saved, /token|secret-sample|cookies/i);
  const loaded = await officialAccounts(dir, run);
  const record = loaded.publicRecords()[0];
  assert.equal(record.source, "official");
  assert.equal(record.credits, 0);
  const row = accountMarkup(record, {}, String, false);
  assert.match(row, /官方授权/);
  assert.match(row, /解除关联/);
  assert.match(row, /quota-grid/);
  assert.match(row, /同步网页次数/);
  assert.doesNotMatch(row, /仅同步账号和积分|不参与任务队列|secret-sample/);
  result = { ...sample, credits: 9.75 };
  await loaded.refresh(record.id);
  assert.equal(loaded.publicRecords()[0].credits, 9.75);
  result = { ...sample, email: "different@example.com" };
  await loaded.refresh(record.id);
  assert.equal(loaded.publicRecords()[0].status, "invalid");
  assert.equal(loaded.publicRecords()[0].credits, 9.75);
  result = sample;
  loaded.start();
  await until(loaded, "connected");
  assert.equal(loaded.publicRecords().length, 1);
  assert.notEqual(loaded.publicRecords()[0].id, record.id);
  await loaded.remove(loaded.publicRecords()[0].id);
  assert.deepEqual(loaded.publicRecords(), []);
  assert.equal(calls.filter((v) => v === "auth logout").length, 2);
});

test("only a listed workspace may be selected when login has no default workspace", async (t) => {
  let selected;
  const { service } = await setup(t, async (id, args) => {
    if (args[0] === "account") {
      if (!selected) throw new LoginError("workspace", "");
      return sample;
    }
    if (args[1] === "list") return [
      { id: "w1", name: "Private" }, { workspace_id: "w2", workspace_name: "Team" }, { id: "--other", name: "Ignored" },
    ];
    if (args[1] === "set") selected = args[2];
  });
  service.start();
  const state = await until(service, "workspace");
  assert.deepEqual(state.choices, ["Private", "Team"]);
  assert.throws(() => service.choose(123), LoginError);
  service.choose(1);
  await until(service, "connected");
  assert.equal(selected, "w2");
  assert.equal(service.publicRecords()[0].workspace, "Team");
});

test("cancellation prevents a late callback from adding an account", async (t) => {
  let finish;
  const { service } = await setup(t, async (_, args) => {
    if (args[1] === "login") await new Promise((resolve) => { finish = resolve; });
    return sample;
  });
  service.start();
  service.cancel();
  finish();
  await delay(20);
  assert.deepEqual(service.state(), { phase: "idle" });
  assert.deepEqual(service.publicRecords(), []);
});

test("errors do not disclose command output or overwrite damaged account data", async (t) => {
  const { dir, service } = await setup(t, async () => { throw new Error("private command output"); });
  service.start();
  const result = await until(service, "error");
  assert.doesNotMatch(result.message, /private command output/);
  const file = path.join(dir, "official-accounts.json");
  await writeFile(file, "{invalid");
  const restored = await officialAccounts(dir);
  assert.throws(() => restored.start(), LoginError);
  assert.equal(await readFile(file, "utf8"), "{invalid");
});

test("bundled Windows CLI supports browser login and account status", { skip: process.platform !== "win32" }, async () => {
  const id = "official:00000000-0000-4000-8000-000000000000";
  await runCli(id, ["auth", "login", "--help"]);
  await runCli(id, ["account", "status", "--help"]);
});
