import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sourceFiles, replaceFiles, restoreBackup } from "../update-manager.mjs";

const required = [
  "web_higgsfield/server.mjs",
  "web_higgsfield/public/index.html",
  "web_higgsfield/update-manager.mjs",
  "web_higgsfield/update-restart.mjs",
];
async function put(root, relative, value) {
  const file = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, value);
}

test("GitHub source allowlist excludes account data, uploads and bundled Node", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hf-update-source-"));
  for (const file of required) await put(root, file, "new");
  await put(root, "web_higgsfield/data/accounts.json", "secret");
  await put(root, "web_higgsfield/uploads/asset.png", "secret");
  await put(root, "node/node.exe", "secret");
  const files = await sourceFiles(root);
  assert.deepEqual(files, [...required].sort());
});

test("install changes only source and rollback restores original bytes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hf-update-install-"));
  const source = path.join(root, "source");
  const install = path.join(root, "install");
  const data = path.join(install, "web_higgsfield", "data");
  for (const file of required) await put(source, file, "new");
  await put(install, "web_higgsfield/server.mjs", "old");
  await put(install, "web_higgsfield/data/accounts.json", "personal account");
  await put(install, "node/node.exe", "existing runtime");
  const result = await replaceFiles(source, install, data, "a".repeat(40));
  assert.equal(result.changedFiles, required.length);
  assert.equal(await readFile(path.join(install, "web_higgsfield/server.mjs"), "utf8"), "new");
  assert.equal(await readFile(path.join(data, "accounts.json"), "utf8"), "personal account");
  assert.equal(await readFile(path.join(install, "node/node.exe"), "utf8"), "existing runtime");
  await restoreBackup(result.manifestPath);
  assert.equal(await readFile(path.join(install, "web_higgsfield/server.mjs"), "utf8"), "old");
  await assert.rejects(readFile(path.join(install, "web_higgsfield/update-restart.mjs")));
  assert.equal(await readFile(path.join(data, "accounts.json"), "utf8"), "personal account");
});
