import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { firefoxAccounts, isFirefoxId } from "../firefox-accounts.mjs";
import { LoginError } from "../official-cli.mjs";

async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hf-firefox-accounts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, service: await firefoxAccounts(dir) };
}

test("Firefox snapshots normalize email, retain zero, and deduplicate by email", async (t) => {
  const { dir, service } = await setup(t);
  const first = await service.sync({
    email: "Owner@Example.com",
    freeGensMap: { muse_video_2_0: 3, happy_wan: 0 },
  });
  assert.ok(isFirefoxId(first.id));
  let rows = service.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, "owner@example.com");
  assert.deepEqual(rows[0].freeGensMap, { muse_video_2_0: 3, happy_wan: 0 });
  const second = await service.sync({ email: "owner@example.com", freeGensMap: { muse_video_2_0: 1 } });
  assert.equal(second.id, first.id);
  rows = service.list();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].freeGensMap, { muse_video_2_0: 1 });
  assert.match(await readFile(path.join(dir, "firefox-accounts.json"), "utf8"), /owner@example\.com/);
});

test("a selected Firefox id cannot be overwritten by another email", async (t) => {
  const { service } = await setup(t);
  const saved = await service.sync({ email: "one@example.com", freeGensMap: { muse_video_2_0: 0 } });
  await assert.rejects(
    service.sync({ id: saved.id, email: "two@example.com", freeGensMap: { muse_video_2_0: 9 } }),
    (error) => error instanceof LoginError && /不一致/.test(error.message),
  );
  assert.equal(service.list()[0].email, "one@example.com");
  assert.deepEqual(service.list()[0].freeGensMap, { muse_video_2_0: 0 });
});

test("invalid email, negative counts, and empty snapshots are rejected", async (t) => {
  const { service } = await setup(t);
  for (const input of [
    { email: "not-an-email", freeGensMap: { muse_video_2_0: 1 } },
    { email: "a@example.com", freeGensMap: { muse_video_2_0: -1 } },
    { email: "a@example.com", freeGensMap: {} },
  ]) {
    await assert.rejects(service.sync(input), LoginError);
  }
  assert.deepEqual(service.list(), []);
});

test("a malformed record is preserved and cannot be replaced", async (t) => {
  const { dir, service } = await setup(t);
  const file = path.join(dir, "firefox-accounts.json");
  const original = "[{\"id\":\"firefox:bad\",\"email\":\"bad@example.com\"}]";
  await writeFile(file, original, "utf8");
  const loaded = await firefoxAccounts(dir);
  assert.deepEqual(loaded.list(), []);
  await assert.rejects(
    loaded.sync({ email: "new@example.com", freeGensMap: { muse_video_2_0: 1 } }),
    LoginError,
  );
  assert.equal(await readFile(file, "utf8"), original);
});

test("an official authorization with the same email is linked for paid routing", async (t) => {
  const { service } = await setup(t);
  await service.sync({ email: "owner@example.com", freeGensMap: { happy_wan: 0 } });
  const linked = service.list([
    { id: "official:123", email: "owner@example.com", status: "ok", plan: "pro", credits: 12, workspace: "Private" },
  ]);
  assert.equal(linked[0].officialId, "official:123");
  assert.equal(linked[0].credits, 12);
  assert.equal(linked[0].workspace, "Private");
  const unlinked = service.list([
    { id: "official:456", email: "other@example.com", status: "ok", credits: 99 },
  ]);
  assert.equal(unlinked[0].officialId, "");
  assert.equal(unlinked[0].credits, null);
});

