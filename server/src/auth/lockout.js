/* sign-in throttling. Two layers, both kept in memory (enough for one server process; a restart or a Render free-tier
   sleep resets them, which is accepted: the PBKDF2 cost and the per-IP layer still slow a guesser down).

   1. per IP address + username: 5 wrong passwords -> 30 seconds locked, so one person mistyping does not lock out the
      whole desk.
   2. per ACCOUNT, across every IP: an attacker rotating addresses is still counted. Failures escalate the lock:
      5 -> 1 minute, 10 -> 5 minutes, 20 -> 30 minutes. A success clears it, and so does an hour without a failure.
      Trade-off: anybody can lock a known account for a while by failing on purpose; the owner can still sign in
      again once the time is up, and the alternative (no limit across IPs) lets a botnet guess for ever.

   Both maps are small LRUs (a Map keeps insertion order): when full, the OLDEST entries go, never everything at once,
   so a flood of random usernames cannot wipe the locks that are active. */
const MAX_FAILS = 5;
const LOCK_MS = 30000;
let maxEntries = 10000;
const entries = new Map();    /* ip|username -> { fails, lockedUntil } */
const accounts = new Map();   /* account key -> { fails, lockedUntil, last } */

const ACCOUNT_TIERS = [[20, 30 * 60000], [10, 5 * 60000], [5, 60000]];   /* [failures so far, lock time], highest first */
const ACCOUNT_DECAY_MS = 3600000;

function key(ip, username) { return ip + '|' + String(username || '').trim().toLowerCase(); }

/* puts an entry at the "newest" end and drops the oldest ones above the limit */
function keep(map, k, e) {
  map.delete(k);
  map.set(k, e);
  while (map.size > maxEntries) map.delete(map.keys().next().value);
}

/* seconds left if locked, else 0 */
export function lockedFor(ip, username, now = Date.now()) {
  const e = entries.get(key(ip, username));
  return e && e.lockedUntil > now ? Math.ceil((e.lockedUntil - now) / 1000) : 0;
}

export function recordFailure(ip, username, now = Date.now()) {
  const k = key(ip, username);
  const e = entries.get(k) || { fails: 0, lockedUntil: 0 };
  e.fails++;
  if (e.fails >= MAX_FAILS) { e.lockedUntil = now + LOCK_MS; e.fails = 0; }
  keep(entries, k, e);
}

export function recordSuccess(ip, username) { entries.delete(key(ip, username)); }

/* ---- per account ---- */
/* `account` is a stable identity: 'uid:<user id>' for an existing account (the same from the web form and the Telegram
   form), 'name:<lower-cased text>' for a name that does not exist (so unknown names behave exactly like real ones) */
export function accountLockedFor(account, now = Date.now()) {
  const e = accounts.get(account);
  return e && e.lockedUntil > now ? Math.ceil((e.lockedUntil - now) / 1000) : 0;
}

export function recordAccountFailure(account, now = Date.now()) {
  const e = accounts.get(account) || { fails: 0, lockedUntil: 0, last: now };
  if (now - e.last > ACCOUNT_DECAY_MS && e.lockedUntil <= now) e.fails = 0;
  e.fails++;
  e.last = now;
  const tier = ACCOUNT_TIERS.find(([n]) => e.fails >= n);
  if (tier) e.lockedUntil = now + tier[1];
  keep(accounts, account, e);
}

export function recordAccountSuccess(account) { accounts.delete(account); }

/* tests */
export function _resetLockouts() { entries.clear(); accounts.clear(); maxEntries = 10000; }
export function _setMaxEntries(n) { maxEntries = n; }
export function _sizes() { return { entries: entries.size, accounts: accounts.size }; }
