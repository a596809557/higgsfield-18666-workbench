import test from "node:test";
import assert from "node:assert/strict";
import { buildCaptureDocument, createBrowserImport } from "../browser-import.mjs";

function jwt(payload) {
  const part = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `x.${part}.y`;
}

test("captured browser cookies become an import-compatible JSON document", () => {
  const token = jwt({ sid: "sess_123", email: "User@Example.com" });
  const out = buildCaptureDocument([
    { name: "analytics", value: "a", domain: ".other.example", path: "/" },
    { name: "datadome", value: "d", domain: ".higgsfield.ai", path: "/", secure: true, sameSite: "Lax" },
    { name: "__session", value: token, domain: "higgsfield.ai", path: "/", httpOnly: true, secure: true },
  ], { freeGens: { items: [{ job_set_type: "kling_4_5_preview", counter: 2 }] }, userAgent: "test-agent", capturedAt: 7 });
  assert.equal(out.email, "user@example.com");
  assert.equal(out.session_id, "sess_123");
  assert.equal(out.captured_at, 7);
  assert.deepEqual(out.free_gens, { kling_4_5_preview: 2 });
  assert.deepEqual(out.cookies.map(cookie => cookie.name), ["__session", "datadome"]);
  assert.equal(out.cookies[0].httpOnly, true);
  assert.equal(out.cookies[0].value, token);
});

test("capture document rejects a missing or malformed session", () => {
  assert.throws(() => buildCaptureDocument([]), /未读到 Higgsfield 会话/);
  assert.throws(() => buildCaptureDocument([{ name: "__session", value: "bad", domain: "higgsfield.ai" }]), /格式无法识别/);
});

test("browser login lifecycle imports once without exposing JSON in public state", async () => {
  let imported;
  const manager = createBrowserImport(async value => {
    imported = value;
    return { email: value.email, added: 1, updated: 0 };
  }, { capture: async report => {
    report("waiting", "请登录");
    return { email: "user@example.com", name: "user@example.com.json", text: "{\"secret\":\"hidden\"}" };
  } });
  assert.equal((await manager.start()).active, true);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(imported.name, "user@example.com.json");
  const state = manager.state();
  assert.equal(state.phase, "connected");
  assert.equal(state.added, 1);
  assert.equal(JSON.stringify(state).includes("secret"), false);
});

test("cancel aborts an active browser login", async () => {
  const manager = createBrowserImport(async () => ({}), { capture: async (_report, signal) =>
    new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })) });
  await manager.start();
  assert.equal(manager.cancel().phase, "canceling");
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(manager.state().phase, "idle");
});
