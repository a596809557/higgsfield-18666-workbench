import test from "node:test";
import assert from "node:assert/strict";
import { browserLaunchArgs, powershellLiteral, shouldActivateBrowser } from "../browser-window-policy.mjs";

test("automatic request browser starts minimized and never requests activation", () => {
  const args = browserLaunchArgs(19222, "C:\\profile", "https://higgsfield.ai/zh/ai/video");
  assert.equal(args.includes("--start-minimized"), true);
  assert.equal(shouldActivateBrowser(false), false);
});

test("an explicit open action may show and activate the request browser", () => {
  const args = browserLaunchArgs(19222, "C:\\profile", "https://higgsfield.ai/zh/ai/video", true);
  assert.equal(args.includes("--start-minimized"), false);
  assert.equal(shouldActivateBrowser(true), true);
});

test("a Windows profile path is quoted for PowerShell without doubling backslashes", () => {
  assert.equal(powershellLiteral("D:\\账号\\profile"), "'D:\\账号\\profile'");
  assert.equal(powershellLiteral("C:\\a'b"), "'C:\\a''b'");
});
