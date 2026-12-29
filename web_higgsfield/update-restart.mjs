import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { restoreBackup } from "./update-manager.mjs";

const [oldPidText, portText, manifestPath, nodePath] = process.argv.slice(2);
const oldPid = Number(oldPidText);
const port = Number(portText);
if (!Number.isInteger(oldPid) || !Number.isInteger(port) || !manifestPath || !nodePath) process.exit(2);
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const serverPath = path.join(manifest.installRoot, "web_higgsfield", "server.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function health() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/update/status`, { signal: AbortSignal.timeout(2000) });
    const body = await response.json();
    return response.ok && body.current === manifest.sha;
  } catch { return false; }
}
async function portOpen() {
  try {
    await fetch(`http://127.0.0.1:${port}/api/update/status`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch { return false; }
}
function launch() {
  const child = spawn(nodePath, [serverPath], {
    cwd: manifest.installRoot, detached: true, windowsHide: true, stdio: "ignore",
  });
  child.on("error", () => {});
  child.unref();
}
for (let i = 0; i < 100 && alive(oldPid); i++) await sleep(100);
if (alive(oldPid)) process.exit(3);
await sleep(1500);
if (!await health()) {
  for (let i = 0; i < 10 && await portOpen(); i++) await sleep(1000);
  if (!await portOpen()) launch();
}
for (let i = 0; i < 40; i++) {
  if (await health()) process.exit(0);
  await sleep(1000);
}
await restoreBackup(manifestPath);
launch();
process.exit(4);
