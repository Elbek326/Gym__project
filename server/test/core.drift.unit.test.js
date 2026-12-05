import { describe, it, expect, vi, beforeEach } from 'vitest';

/* the database is replaced: this file tests how the in-memory copy behaves when saving or reloading fails */
vi.mock('../src/db.js', () => ({ query: vi.fn(), tx: vi.fn() }));
const { query, tx } = await import('../src/db.js');
const { run, _resetForTests, _isLoaded } = await import('../src/core.js');

const selects = () => query.mock.calls.filter((c) => /^SELECT \* FROM/.test(c[0])).length;

beforeEach(() => {
  vi.restoreAllMocks();
  query.mockReset(); tx.mockReset();
  query.mockResolvedValue({ rows: [] });
  tx.mockResolvedValue(undefined);
  _resetForTests();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const change = (G) => G.Store.write('products', { id: 'p1', name: 'x', category: 'c', price: 1, cost: 1, stock: 1, created_at: '2026-01-01T00:00:00' });

describe('memory never drifts from the database', () => {
  it('loads the 9 in-memory tables (not the audit log) on the first call, once', async () => {
    await run(null, () => 1);
    expect(selects()).toBe(9);
    await run(null, () => 1);
    expect(selects()).toBe(9);
  });

  it('a failed save reloads memory from the database', async () => {
    await run(null, () => 1);
    tx.mockRejectedValueOnce(new Error('disk full'));
    await expect(run(null, change)).rejects.toThrow('disk full');
    expect(selects()).toBe(18);       /* the reload after the failure */
    expect(_isLoaded()).toBe(true);
  });

  it('if the reload fails too, the next call reloads BEFORE acting', async () => {
    await run(null, () => 1);
    tx.mockRejectedValueOnce(new Error('save failed'));
    query.mockRejectedValue(new Error('db down'));
    await expect(run(null, change)).rejects.toThrow('save failed');
    expect(_isLoaded()).toBe(false);  /* memory is not trusted any more */

    query.mockResolvedValue({ rows: [] });
    const before = selects();
    let sawLoadedAtStart = null;
    await run(null, () => { sawLoadedAtStart = _isLoaded(); });
    expect(sawLoadedAtStart).toBe(true);        /* it was reloaded before fn ran */
    expect(selects()).toBe(before + 9);
  });
});
