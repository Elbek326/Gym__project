import { describe, it, expect, beforeEach } from 'vitest';
import {
  _resetLockouts, _setMaxEntries, _sizes, accountLockedFor, lockedFor, recordAccountFailure, recordAccountSuccess, recordFailure, recordSuccess
} from '../src/auth/lockout.js';
import { looksLikePhone, phoneKey } from '../src/tg/phone.js';

beforeEach(() => _resetLockouts());
const fail = (ip, name, n, now) => { for (let i = 0; i < n; i++) recordFailure(ip, name, now); };

describe('per IP + username limiter', () => {
  it('5 failures lock for 30 seconds, a success clears', () => {
    fail('1.1.1.1', 'Ali', 4, 1000);
    expect(lockedFor('1.1.1.1', 'ali', 1000)).toBe(0);
    recordFailure('1.1.1.1', 'ali', 1000);
    expect(lockedFor('1.1.1.1', 'ALI', 1000)).toBe(30);
    expect(lockedFor('1.1.1.1', 'ali', 31000)).toBe(0);
    recordSuccess('1.1.1.1', 'ali');
  });

  it('a full table evicts only the OLDEST entries, never every lock at once', () => {
    _setMaxEntries(4);
    const now = 5000;
    fail('ip', 'oldest', 5, now);          /* locked, but the oldest entry */
    fail('ip', 'b', 5, now);
    fail('ip', 'c', 5, now);
    fail('ip', 'd', 1, now);
    expect(_sizes().entries).toBe(4);
    fail('ip', 'e', 1, now);               /* over the limit: one goes */
    expect(_sizes().entries).toBe(4);
    expect(lockedFor('ip', 'oldest', now)).toBe(0);   /* evicted */
    expect(lockedFor('ip', 'b', now)).toBeGreaterThan(0);   /* still locked: the table was NOT cleared */
    expect(lockedFor('ip', 'c', now)).toBeGreaterThan(0);
  });

  it('a flood of random usernames keeps the table at its limit', () => {
    _setMaxEntries(50);
    for (let i = 0; i < 500; i++) recordFailure('ip', 'rnd' + i);
    expect(_sizes().entries).toBe(50);
  });
});

describe('per account limiter (across IPs)', () => {
  const fails = (n, now = 0) => { for (let i = 0; i < n; i++) recordAccountFailure('uid:1', now); };
  it('escalates: 5 -> 1 min, 10 -> 5 min, 20 -> 30 min', () => {
    fails(4);
    expect(accountLockedFor('uid:1', 0)).toBe(0);
    fails(1);
    expect(accountLockedFor('uid:1', 0)).toBe(60);
    fails(5, 61000);
    expect(accountLockedFor('uid:1', 61000)).toBe(300);
    fails(10, 400000);
    expect(accountLockedFor('uid:1', 400000)).toBe(1800);
    expect(accountLockedFor('uid:1', 400000 + 1801000)).toBe(0);
  });
  it('is per account: another account is not affected, a success clears', () => {
    fails(5);
    expect(accountLockedFor('uid:2', 0)).toBe(0);
    recordAccountSuccess('uid:1');
    expect(accountLockedFor('uid:1', 0)).toBe(0);
  });
  it('an hour without a failure forgets the old ones (when not locked)', () => {
    fails(4, 0);
    recordAccountFailure('uid:1', 2 * 3600000);   /* the 5th, but two hours later: counts as the 1st */
    expect(accountLockedFor('uid:1', 2 * 3600000)).toBe(0);
  });
});

describe('phone spellings share one key', () => {
  it('every way of typing the same number gives the same key', () => {
    const variants = ['+998 90 123 45 67', '998901234567', '901234567', '90-123-45-67', '(90) 123 45 67'];
    expect(new Set(variants.map(phoneKey)).size).toBe(1);
    expect(variants.every(looksLikePhone)).toBe(true);
    expect(looksLikePhone('ali')).toBe(false);
  });
});

import { deniedReason } from '../src/api/denied.js';
describe('denied reasons', () => {
  it('maps the check-in refusal codes; "already_in" and unknown codes are not a denied arrival', () => {
    expect(deniedReason('not_started')).toBe('not_started');
    expect(deniedReason('already_in')).toBeNull();
    expect(deniedReason('Plan starts on 05.12.2026.')).toBeNull();   /* the text no longer matters */
  });
});
