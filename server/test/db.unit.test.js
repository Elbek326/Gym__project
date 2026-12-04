import { describe, it, expect, vi, afterEach } from 'vitest';
import { tx, _setPoolForTests } from '../src/db.js';

/* a fake pool whose connection records what was sent and can fail on chosen statements */
function fake(failOn = []) {
  const sent = [];
  const client = {
    query: vi.fn(async (sql) => { sent.push(sql); if (failOn.includes(sql)) throw new Error('boom ' + sql); return { rows: [] }; }),
    release: vi.fn()
  };
  _setPoolForTests({ connect: async () => client });
  return { client, sent };
}
afterEach(() => _setPoolForTests(null));

describe('tx()', () => {
  it('commits and releases the connection normally', async () => {
    const { client, sent } = fake();
    expect(await tx(async () => 42)).toBe(42);
    expect(sent).toEqual(['BEGIN', 'COMMIT']);
    expect(client.release).toHaveBeenCalledWith(undefined);
  });
  it('rolls back and rethrows the original error', async () => {
    const { client, sent } = fake();
    await expect(tx(async () => { throw new Error('rule failed'); })).rejects.toThrow('rule failed');
    expect(sent).toEqual(['BEGIN', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledWith(undefined);
  });
  it('a failing ROLLBACK does not hide the original error, and the broken connection is destroyed', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client } = fake(['ROLLBACK']);
    await expect(tx(async () => { throw new Error('original'); })).rejects.toThrow('original');
    const arg = client.release.mock.calls[0][0];
    expect(arg).toBeInstanceOf(Error);   /* release(err): the pool throws this connection away */
    spy.mockRestore();
  });
});
