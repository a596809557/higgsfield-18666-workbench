export function banMarker(error) {
  const text = String(error?.message || error || "");
  if (/\baccount_blocked\b/i.test(text) && /\b(?:HTTP\s*)?423\b/i.test(text)) return "account_blocked";
  if (/\b(?:user[_\s-]?banned|account[_\s-]?banned|banned)\b/i.test(text)) return "banned";
  return "";
}

export function isConfirmedBanned(account) {
  return account?.source === "import" &&
    account.status === "invalid" &&
    (account.banReason === "account_blocked" || account.banReason === "banned" ||
      Boolean(banMarker(account.lastError)));
}

export function accountHealthSummary(accounts) {
  const result = { alive: 0, banned: 0, unverified: 0, total: accounts.length };
  for (const account of accounts) {
    if (isConfirmedBanned(account)) result.banned++;
    else if (account.status === "ok" && !account.lastError) result.alive++;
    else result.unverified++;
  }
  return result;
}
