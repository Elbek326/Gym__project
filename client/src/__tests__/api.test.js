// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import G from '../core/gym.js';
import { api, net, forgetResponses } from '../api.js';
import { tg } from '../tg.js';

/* a minimal fetch Response: status, ok, text() */
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)) });
let fetchMock;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  net.pending = 0; net.status = 'online'; net.onStatus = null; net.onUnauthorized = null;
  tg.active = false; tg.initData = '';
  forgetResponses();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('api.js: errors', () => {
  it('a 401 calls onUnauthorized; when the app went to the login screen the error says so', async () => {
    const seen = vi.fn(() => true);
    net.onUnauthorized = seen;
    fetchMock.mockResolvedValue(reply(401, { error: 'Please sign in first.' }));
    const err = await api.get('/api/dashboard').catch((e) => e);
    expect(err).toBeInstanceOf(G.AppError);
    expect(err.message).toBe('Please sign in first.');
    expect(err.signedOut).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('a 401 with no handler (the login form itself) is a plain error', async () => {
    fetchMock.mockResolvedValue(reply(401, { error: 'Wrong username or password.' }));
    const err = await api.post('/api/auth/login', { username: 'a', password: 'b' }).catch((e) => e);
    expect(err.message).toBe('Wrong username or password.');
    expect(err.signedOut).toBe(false);
  });

  it('a 401 forgets the saved answers: nothing of a signed-out user is replayed', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { n: 1 }));
    await api.get('/api/x');
    fetchMock.mockResolvedValueOnce(reply(401, { error: 'Please sign in first.' }));
    await api.get('/api/y').catch(() => {});
    fetchMock.mockResolvedValueOnce(reply(304));
    await expect(api.get('/api/x')).rejects.toThrow('Something went wrong: 304');   /* no saved body any more */
  });

  it('a 5xx with the server\'s message shows it, and a write marks the connection as failed', async () => {
    const statuses = [];
    net.onStatus = (s) => statuses.push(s);
    fetchMock.mockResolvedValue(reply(500, { error: 'Internal server error' }));
    await expect(api.post('/api/members', {})).rejects.toThrow('Internal server error');
    expect(statuses).toEqual(['saving', 'error']);
    expect(net.pending).toBe(0);
  });

  it('a 502 with an HTML page (the proxy is up, the server is not) reads as "could not reach the server"', async () => {
    fetchMock.mockResolvedValue(reply(502, '<html>Bad gateway</html>'));
    await expect(api.get('/api/dashboard')).rejects.toThrow('Could not reach the server.');
  });

  it('a 404 with no body reads as "something went wrong: 404"', async () => {
    fetchMock.mockResolvedValue(reply(404));
    await expect(api.get('/api/nope')).rejects.toThrow('Something went wrong: 404');
  });

  it('a network failure is "could not reach the server" and flags the status', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(api.put('/api/settings', {})).rejects.toThrow('Could not reach the server.');
    expect(net.status).toBe('error');
  });

  it('a refused check-in carries the reason code', async () => {
    fetchMock.mockResolvedValue(reply(400, { error: 'Ali is frozen.', denied: 'frozen' }));
    const err = await api.post('/api/members/m1/checkin').catch((e) => e);
    expect(err.denied).toBe('frozen');
  });
});

describe('api.js: reads', () => {
  it('a 2xx answer is parsed; a 304 that reaches the page is answered with the last good body', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { rows: [1, 2] }));
    expect(await api.get('/api/members')).toEqual({ rows: [1, 2] });
    fetchMock.mockResolvedValueOnce(reply(304));
    expect(await api.get('/api/members')).toEqual({ rows: [1, 2] });
  });

  it('a 304 for an address never fetched before is an error, not an empty page', async () => {
    fetchMock.mockResolvedValue(reply(304));
    await expect(api.get('/api/never')).rejects.toThrow();
  });

  it('raw = true returns the text exactly as the server sent it', async () => {
    fetchMock.mockResolvedValue(reply(200, '{"a":1}'));
    expect(await api.get('/api/admin/backup', true)).toBe('{"a":1}');
  });
});

describe('api.js: the Telegram Mini App header', () => {
  const headersOf = () => fetchMock.mock.calls[0][1].headers;

  it('inside the Mini App every request carries X-Telegram-Init-Data', async () => {
    tg.active = true; tg.initData = 'query_id=AA&hash=bb';
    fetchMock.mockResolvedValue(reply(200, {}));
    await api.get('/api/auth/me');
    expect(headersOf()['X-Telegram-Init-Data']).toBe('query_id=AA&hash=bb');
    fetchMock.mockClear();
    await api.post('/api/telegram/unlink');
    expect(headersOf()['X-Telegram-Init-Data']).toBe('query_id=AA&hash=bb');
    expect(headersOf()['Content-Type']).toBe('application/json');
  });

  it('on the normal site the header is never sent', async () => {
    fetchMock.mockResolvedValue(reply(200, {}));
    await api.get('/api/auth/me');
    expect(headersOf()).not.toHaveProperty('X-Telegram-Init-Data');
    expect(fetchMock.mock.calls[0][1].credentials).toBe('same-origin');
  });
});
