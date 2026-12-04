import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { GYM, prepareHashes, fresh, mkMember, timePlan, sessionsPlan, TODAY, advanceDays } from './_helpers.js';

beforeAll(prepareHashes);
beforeEach(() => fresh());

/* the shape of the indexes as plain ids, so a live (incremental) copy can be compared with a full rebuild */
function shape(x) {
  const ids = (a) => a.map((r) => r.id);
  const out = { subsBy: {}, visitsBy: {}, activeSub: {}, lastVisit: { ...x.lastVisit }, payBy: {}, days: {} };
  Object.keys(x.subsBy).forEach((k) => { out.subsBy[k] = ids(x.subsBy[k]); });
  Object.keys(x.visitsBy).forEach((k) => { out.visitsBy[k] = ids(x.visitsBy[k]); });
  Object.keys(x.activeSub).forEach((k) => { out.activeSub[k] = x.activeSub[k] ? x.activeSub[k].id : null; });
  Object.keys(x.payBy).forEach((k) => { if (x.payBy[k]) out.payBy[k] = x.payBy[k]; });
  Object.keys(x.days).forEach((t) => {
    out.days[t] = {};
    Object.keys(x.days[t]).forEach((d) => { out.days[t][d] = Object.keys(x.days[t][d].rows).sort(); });
  });
  return out;
}
function same() { expect(shape(GYM.indexes())).toEqual(shape(GYM.rebuiltIdx())); }

describe('incremental indexes', () => {
  it('stay equal to a full rebuild across check-ins, plans, payments, shop and member deletion', async () => {
    const a = await mkMember('Ali', timePlan({ price: 100000, paid: 60000 }));
    const b = await mkMember('Vali', sessionsPlan({ total_sessions: 5, price: 50000, paid: 50000 }));
    GYM.indexes();                       /* from here on every change is incremental */
    GYM.checkIn(a.id); GYM.checkIn(b.id);
    same();
    advanceDays(1); GYM.checkIn(a.id);
    GYM.addPayment(a.id, { amount: 40000, category: 'membership' });
    GYM.addSubscription(a.id, timePlan({ start_date: '2026-03-11', end_date: '2026-04-11', price: 10, paid: 10 }));
    same();
    GYM.extendSubscription(a.id, { days: 3 });
    GYM.saveProduct({ name: 'Water', price: 5000, stock: 10, cost: 0 });
    const p = GYM.values('products')[0];
    GYM.sellProduct(p.id, { qty: 2, client: a.id });
    GYM.addExpense({ category: 'rent', amount: 1000, date: '2026-03-09' });
    GYM.addIncome({ category: 'day pass', amount: 3000 });
    same();
    expect(GYM.byDay('visits', TODAY)).toHaveLength(2);
    expect(GYM.byDay('visits', '2026-03-11')).toHaveLength(1);
    GYM.deleteClient(a.id);              /* its payments stay, unlinked; subs and visits go */
    same();
    expect(GYM.visitsOf(a.id)).toEqual([]);
    expect(GYM.activeSub(a.id)).toBe(null);
    expect(GYM.byDay('visits', '2026-03-11')).toHaveLength(0);
    expect(GYM.indexes().payBy[a.id] || 0).toBe(0);
  });

  it('moves a row between days and between members when it is rewritten in place', async () => {
    const a = await mkMember('Ali', timePlan());
    const b = await mkMember('Vali', timePlan());
    const v = GYM.checkIn(a.id).visit;
    GYM.addPayment(a.id, { amount: 1000, category: 'membership' });
    GYM.addExpense({ category: 'rent', amount: 500, date: TODAY });
    GYM.indexes();
    const ex = GYM.values('expenses')[0];
    ex.date = '2026-03-02'; GYM._put('expenses', ex);
    expect(GYM.byDay('expenses', TODAY)).toHaveLength(0);
    expect(GYM.byDay('expenses', '2026-03-02')).toHaveLength(1);
    v.visit_date = '2026-03-05'; v.client = b.id; GYM._put('visits', v);
    expect(GYM.visitsOf(a.id)).toHaveLength(0);
    expect(GYM.visitsOf(b.id)).toHaveLength(1);
    expect(GYM.indexes().lastVisit[b.id]).toBe('2026-03-05');
    expect(GYM.indexes().lastVisit[a.id]).toBeUndefined();
    const tx = GYM.values('txns').find((t) => t.txn_type === 'payment' && t.amount === 1000);
    tx.client = b.id; tx.amount = 700; GYM._put('txns', tx);
    expect(GYM.indexes().payBy[b.id]).toBe(300700);
    expect(GYM.indexes().payBy[a.id]).toBe(300000);
    same();
    GYM._del('visits', v.id); GYM._del('txns', tx.id);
    same();
    expect(GYM.byDay('visits', '2026-03-05')).toEqual([]);
  });

  it('writing an audit row (or any non-indexed table) keeps the indexes', async () => {
    const a = await mkMember('Ali', timePlan());
    GYM.checkIn(a.id);
    const before = GYM.indexes();
    GYM.audit('X', 'y');
    GYM._put('products', { id: 'p1', name: 'Z', price: 1, stock: 1 });
    expect(GYM.indexes()).toBe(before);
    expect(GYM.visitsOf(a.id)).toHaveLength(1);
  });

  it('loadState and restoring a backup rebuild from scratch', async () => {
    const a = await mkMember('Ali', timePlan());
    GYM.checkIn(a.id); GYM.indexes();
    const snap = JSON.parse(JSON.stringify(GYM.S()));
    GYM.loadState(snap);
    same();
    expect(GYM.visitsOf(a.id)).toHaveLength(1);
  });

  it('keeps iterating safe when a loop over subsOf() writes (copy on write)', async () => {
    const a = await mkMember('Ali', timePlan());
    GYM.addSubscription(a.id, timePlan({ start_date: '2026-03-11', end_date: '2026-04-11' }));
    const list = GYM.subsOf(a.id);
    const n = list.length;
    list.forEach((s) => { GYM._put('subs', s); });
    expect(list).toHaveLength(n);
    same();
  });

  it('byDay refuses a table without a date', () => {
    expect(() => GYM.byDay('clients', TODAY)).toThrow('Unknown table.');
  });
});

describe('phoneKey and duplicate phones', () => {
  it('uses the last 9 digits, or all digits when shorter', () => {
    expect(GYM.phoneKey('+998 90 123 45 67')).toBe('901234567');
    expect(GYM.phoneKey('90 123 45 67')).toBe('901234567');
    expect(GYM.phoneKey('998901234567')).toBe('901234567');
    expect(GYM.phoneKey('12-34')).toBe('1234');
    expect(GYM.phoneKey(null)).toBe('');
  });
  it('catches a duplicate typed without the country code, on add and on edit', async () => {
    const a = await GYM.createClient({ name: 'Ali', phone: '+998 90 123 45 67' });
    await expect(GYM.createClient({ name: 'Vali', phone: '90 123 45 67' })).rejects.toThrow('This phone number already belongs to Ali.');
    const b = await GYM.createClient({ name: 'Vali', phone: '91 000 00 00' });
    await expect(GYM.updateClient(b.id, { name: 'Vali', phone: '90-123-45-67' })).rejects.toThrow('This phone number already belongs to Ali.');
    await expect(GYM.updateClient(a.id, { name: 'Ali', phone: '901234567' })).resolves.toBeTruthy();   /* its own number is fine */
  });
  it('member search still finds by typed digits', async () => {
    await GYM.createClient({ name: 'Ali', phone: '+998 90 123 45 67' });
    expect(GYM.memberRows({ q: '998901' }).rows).toHaveLength(1);
  });
});
