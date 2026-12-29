import { test } from "node:test";
import assert from "node:assert/strict";
import { accountHealthSummary, banMarker, isConfirmedBanned } from "../public/account-health.js";

test("only explicit account ban signals count as banned", () => {
  assert.equal(banMarker("HTTP 423 account_blocked"), "account_blocked");
  assert.equal(banMarker("User banned"), "banned");
  for (const text of ["HTTP 401", "Cookie 登录失效或账号已被封禁", "HTTP 429 rate_limit_reached", "HTTP 403 forbidden"]) {
    assert.equal(banMarker(text), "");
  }
});

test("live, banned, and unverified statuses remain separate", () => {
  const accounts = [
    { source: "import", status: "ok" },
    { source: "official", status: "ok" },
    { source: "import", status: "invalid", banReason: "account_blocked" },
    { source: "import", status: "invalid", lastError: "HTTP 423 account_blocked" },
    { source: "import", status: "invalid", lastError: "Cookie 登录失效或账号已被封禁" },
    { source: "firefox", status: "snapshot" },
    { source: "import", status: "unchecked" },
  ];
  assert.deepEqual(accountHealthSummary(accounts), { total: 7, alive: 2, banned: 2, unverified: 3 });
  assert.equal(isConfirmedBanned(accounts[4]), false);
  assert.equal(isConfirmedBanned(accounts[5]), false);
});
