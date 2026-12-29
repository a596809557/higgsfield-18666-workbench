import { test } from "node:test";
import assert from "node:assert/strict";
import { accountHealthSummary, banMarker, isUnavailableAccount } from "../public/account-health.js";

test("only explicit account ban signals count as banned", () => {
  assert.equal(banMarker("HTTP 423 account_blocked"), "account_blocked");
  assert.equal(banMarker("User banned"), "banned");
  for (const text of ["HTTP 401", "Cookie 登录失效或账号已被封禁", "HTTP 429 rate_limit_reached", "HTTP 403 forbidden"]) {
    assert.equal(banMarker(text), "");
  }
});

test("live, unusable, and unverified statuses remain separate", () => {
  const accounts = [
    { source: "import", status: "ok" },
    { source: "official", status: "ok" },
    { source: "import", status: "invalid", banReason: "account_blocked" },
    { source: "import", status: "invalid", lastError: "HTTP 423 account_blocked" },
    { source: "import", status: "invalid", lastError: "Cookie 登录失效或账号已被封禁" },
    { source: "import", status: "ok", lastError: "账号信息刷新失败" },
    { source: "firefox", status: "snapshot" },
    { source: "import", status: "unchecked" },
    { source: "import", status: "ok", quotaError: "模型次数刷新失败" },
  ];
  assert.deepEqual(accountHealthSummary(accounts), { total: 9, alive: 3, unavailable: 4, unverified: 2 });
  assert.equal(isUnavailableAccount(accounts[4]), true);
  assert.equal(isUnavailableAccount(accounts[5]), true);
  assert.equal(isUnavailableAccount(accounts[6]), false);
});
