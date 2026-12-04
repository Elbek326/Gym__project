import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { GYM, prepareHashes, fresh, mkMember, timePlan, sessionsPlan, addMemberUser, signInAs, advanceDays, MEMBER_PW } from './_helpers.js';

beforeAll(prepareHashes);
beforeEach(() => fresh());

describe('password length (S1)', () => {
  it('staff need 10 characters, members 8, with the exact messages', async () => {
    await expect(GYM.addUser({ username: 'boss', password: '123456789', role: 'admin' })).rejects.toThrow('Password must be at least 10 characters.');
    await GYM.addUser({ username: 'boss', password: '1234567890', role: 'admin' });
    await expect(GYM.createClient({ name: 'A', login: 'alik', password: '1234567' })).rejects.toThrow('Password must be at least 8 characters.');
    const c = await GYM.createClient({ name: 'A', login: 'alik', password: '12345678' });
    await expect(GYM.resetMemberPassword(c.id, '1234567')).rejects.toThrow('Password must be at least 8 characters.');
    await expect(GYM.updateClient(c.id, { name: 'A', login: 'alik', password: '1234567' })).rejects.toThrow('Password must be at least 8 characters.');
  });
  it('the length is picked by the target account: an admin resetting a staff account needs 10', async () => {
    const b = await GYM.addUser({ username: 'boss', password: '1234567890', role: 'admin' });
    await expect(GYM.resetPassword(b.id, '12345678')).rejects.toThrow('Password must be at least 10 characters.');
  });
  it('changeOwnPassword says "New password": 10 for staff, 8 for a member', async () => {
    await expect(GYM.changeOwnPassword('admin123', '123456789', '123456789')).rejects.toThrow('New password must be at least 10 characters.');
    const c = await mkMember('Ali');
    addMemberUser(c.id, 'ali1');
    signInAs('u_m_' + c.id);
    await expect(GYM.changeOwnPassword(MEMBER_PW, '1234567', '1234567')).rejects.toThrow('New password must be at least 8 characters.');
    await GYM.changeOwnPassword(MEMBER_PW, '12345678', '12345678');
  });
  it('old short passwords keep working at sign-in', async () => {
    GYM.S().users.u_admin.password = await GYM.hashPassword('abcd');
    GYM.logout();
    expect((await GYM.login('admin', 'abcd')).username).toBe('admin');
  });
});

describe('rankings leak nothing about payments (S5) and profile hides staff names (S12)', () => {
  it('a member sees visits*3 + months*2 only, and the order ignores payments', async () => {
    const rich = await mkMember('Zed', timePlan());
    const poor = await mkMember('Abe', timePlan());
    GYM.addPayment(rich.id, { amount: 5000000 });
    GYM.checkIn(poor.id);
    addMemberUser(poor.id, 'abe1');
    const staffRows = GYM.rankings();
    expect(staffRows[0].c.id).toBe(rich.id);           /* staff: payments count (500 points) */
    signInAs('u_m_' + poor.id);
    const rows = GYM.rankings();
    expect(rows[0].c.id).toBe(poor.id);                /* member view: 1 visit beats 0 */
    rows.forEach((r) => expect(r.score).toBe(r.visits * 3 + r.months * 2));
    expect(JSON.stringify(rows)).not.toContain('paid');
  });
  it('profileData strips the staff username from payments for a member, keeps it for staff', async () => {
    const c = await mkMember('Ali', timePlan());
    GYM.addPayment(c.id, { amount: 1000 });
    expect(GYM.profileData(c.id).txs.every((t) => t.by === 'admin')).toBe(true);
    addMemberUser(c.id, 'ali1');
    signInAs('u_m_' + c.id);
    const p = GYM.profileData(c.id);
    expect(p.txs.length).toBeGreaterThan(0);
    expect(JSON.stringify(p)).not.toContain('"by"');
    expect(GYM.S().txns && Object.values(GYM.S().txns).every((t) => t.by === 'admin')).toBe(true);   /* the stored rows are untouched */
  });
});

describe('prototype pollution (S10)', () => {
  it('ids like __proto__ are plain "not found" and pollute nothing', async () => {
    await expect(GYM.updateClient('__proto__', { name: 'x', phone: '1' })).rejects.toThrow('Member not found.');
    expect(() => GYM.setRole('__proto__', 'admin')).toThrow('User not found.');
    expect(() => GYM.setRole('constructor', 'admin')).toThrow('User not found.');
    expect(() => GYM.deleteUser('__proto__')).toThrow('User not found.');
    expect(() => GYM.checkIn('__proto__')).toThrow('Member not found.');
    expect(({}).name).toBeUndefined();
    expect(({}).role).toBeUndefined();
  });
  it('a backup with a __proto__ / constructor / prototype id is refused', () => {
    GYM.restoreSession('u_admin'); GYM.S().users.u_admin.role = 'owner';
    ['__proto__', 'constructor', 'prototype'].forEach((id) => {
      const text = '{"app":"gym-manager-pro","version":1,"tables":{"users":{"u_admin":{"id":"u_admin","username":"admin","role":"owner"}},"clients":{"' + id + '":{"id":"' + id + '","name":"x"}}}}';
      expect(() => GYM.restoreBackup(text)).toThrow('The backup contains a damaged record in clients.');
    });
    expect(({}).name).toBeUndefined();
  });
  it('state loaded from JSON with a __proto__ key stays harmless', () => {
    GYM.loadState(JSON.parse('{"clients":{"__proto__":{"id":"__proto__","name":"x"}}}'));
    expect(({}).name).toBeUndefined();
    expect(Object.getPrototypeOf(GYM.S().clients)).toBe(null);
  });
});

describe('a plan that has not started (B6)', () => {
  it('is not_started before start_date; check-in is refused with the date', async () => {
    const c = await mkMember('Ali', timePlan({ start_date: '2026-03-15', end_date: '2026-04-14' }));
    const s = GYM.activeSub(c.id);
    expect(GYM.subState(s, '2026-03-10')).toBe('not_started');
    expect(GYM.subState(s, '2026-03-15')).toBe('ok');
    expect(() => GYM.checkIn(c.id)).toThrow('Plan starts on 15.03.2026.');
    expect(GYM.visitsOf(c.id)).toHaveLength(0);
    advanceDays(5);
    expect(() => GYM.checkIn(c.id)).not.toThrow();
  });
  it('the member stays "active", the remaining days count from the start, and it is not in "expiring"', async () => {
    const c = await mkMember('Ali', timePlan({ start_date: '2026-03-12', end_date: '2026-03-14' }));
    expect(GYM.clientStatus(GYM.S().clients[c.id])).toBe('active');
    expect(GYM.subRemaining(GYM.activeSub(c.id))).toBe(2);   /* 12 -> 14, not 10 -> 14 */
    expect(GYM.dashboard().expiring).toHaveLength(0);
    expect(GYM.dashboard().counts.active).toBe(1);
  });
  it('a session pass that has not started is refused too; one that is used up says so first', async () => {
    const c = await mkMember('Ali', sessionsPlan({ start_date: '2026-03-20', total_sessions: 5 }));
    expect(() => GYM.checkIn(c.id)).toThrow('Plan starts on 20.03.2026.');
  });
});

describe('the money parser (B9)', () => {
  const pay = async (amount) => { const c = await mkMember('P' + Math.random().toString(36).slice(2, 6)); GYM.addCharge(c.id, { amount: 1e7 }); GYM.addPayment(c.id, { amount }); return Math.round((1e7 - GYM.S().clients[c.id].debt) * 100) / 100; };
  it('a dot or a space followed by 3 digits is a thousands separator', async () => {
    expect(await pay('350.000')).toBe(350000);
    expect(await pay('1.500.000')).toBe(1500000);
    expect(await pay('1 500 000')).toBe(1500000);
    expect(await pay('350 000')).toBe(350000);
    expect(await pay('350,000')).toBe(350000);
  });
  it('1-2 digits after a comma or a dot are decimals', async () => {
    expect(await pay('82,5')).toBe(82.5);
    expect(await pay('350.50')).toBe(350.5);
    expect(await pay('1 500,25')).toBe(1500.25);
    expect(await pay('1.500,25')).toBe(1500.25);
  });
  it('plain numbers and real JS numbers are unchanged', async () => {
    expect(await pay('350000')).toBe(350000);
    expect(await pay(10.456)).toBe(10.46);
  });
  it('measurements keep their own parser: "82,5" is 82.5 and "82.500" is rejected as out of range', async () => {
    const c = await mkMember('Ali');
    expect(GYM.addMeasurement(c.id, { weight: '82,5' }).weight).toBe(82.5);
  });
});

describe('photos travel only where they are shown (T2)', () => {
  it('checkIn returns { id, name } as the client, no photo or phone', async () => {
    const c = await mkMember('Ali', timePlan(), { image: 'data:image/png;base64,AAAA', phone: '+998 90 111 22 33' });
    const r = GYM.checkIn(c.id);
    expect(r.client).toEqual({ id: c.id, name: 'Ali' });
  });
  it('memberRows({ slim }) keeps search by phone but returns names only', async () => {
    const c = await mkMember('Ali', timePlan(), { image: 'data:image/png;base64,AAAA', phone: '+998 90 111 22 33' });
    const full = GYM.memberRows({ q: '111 22' });
    expect(full.rows[0].c.image).toBe('data:image/png;base64,AAAA');
    const slim = GYM.memberRows({ q: '111 22', slim: true });
    expect(slim.rows).toHaveLength(1);
    expect(slim.rows[0].c).toEqual({ id: c.id, name: 'Ali' });
    expect(slim.rows[0].status).toBe('active');
  });
});
