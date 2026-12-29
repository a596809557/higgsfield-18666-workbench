export function banMarker(error) {
  const text = String(error?.message || error || "");
  if (/\baccount_blocked\b/i.test(text) && /\b(?:HTTP\s*)?423\b/i.test(text)) return "account_blocked";
  if (/\b(?:user[_\s-]?banned|account[_\s-]?banned|banned)\b/i.test(text)) return "banned";
  return "";
}

export function isUnavailableAccount(account) {
  return account?.source === "import" &&
    (account.status === "invalid" || Boolean(account.lastError));
}

export function accountHealthSummary(accounts) {
  const result = { alive: 0, unavailable: 0, unverified: 0, total: accounts.length };
  for (const account of accounts) {
    if (isUnavailableAccount(account)) result.unavailable++;
    else if (account.status === "ok" && !account.lastError) result.alive++;
    else result.unverified++;
  }
  return result;
}
