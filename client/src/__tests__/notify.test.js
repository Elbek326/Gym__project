// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/* the poll's own pieces are replaced: what is tested is notify.js's bookkeeping (what counts as new, when to toast, when to redraw) */
vi.mock('../api.js', () => ({ api: { get: vi.fn() } }));
vi.mock('../ui/toast.js', () => ({ toast: vi.fn() }));
vi.mock('../pages/daily.js', () => ({ denyText: (c) => 'denied:' + c }));

const POLL_MS = 12000;
let N, api, toast, state;

const visit = (id, memberId, time, name = 'Ali') => ({ id, time, member: { id: memberId, name, image: null } });
const day = (date, visits = [], denied = []) => ({ date, visits, denied });
/* the next answer of GET /api/daily, then let one poll round run */
async function poll(D) { api.get.mockResolvedValueOnce(D); await vi.advanceTimersByTimeAsync(POLL_MS); }

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  document.body.innerHTML = '<button id="bell-btn" hidden></button>';
  window.scrollTo = vi.fn();
  ({ api } = await import('../api.js'));
  ({ toast } = await import('../ui/toast.js'));
  state = await import('../state.js');
  N = await import('../notify.js');
  state.session.user = { id: 'u1', username: 'admin', role: 'admin' };
  state.ui.route = { page: 'dashboard', id: null };
  state.hooks.render = vi.fn(async () => {});
  api.get.mockReset(); toast.mockReset();
});
afterEach(() => {
  state.session.user = null;
  N.syncNotify();   /* signed out: stops the timer */
  vi.useRealTimers();
});

/* starts the poll with the first answer (which only fills the "seen" set) */
async function start(first) {
  api.get.mockResolvedValueOnce(first);
  N.syncNotify();
  await vi.advanceTimersByTimeAsync(0);
}

describe('notify.js: arrivals', () => {
  it('the first poll only remembers: no toast for visits that were already there', async () => {
    await start(day('2026-03-10', [visit('v1', 'm1', '09:00')]));
    expect(toast).not.toHaveBeenCalled();
    expect(state.hooks.render).not.toHaveBeenCalled();
    expect(document.getElementById('bell-btn').hidden).toBe(false);
  });

  it('a visit that arrives later is toasted once and the dashboard is redrawn once', async () => {
    await start(day('2026-03-10', [visit('v1', 'm1', '09:00')]));
    const D = day('2026-03-10', [visit('v1', 'm1', '09:00'), visit('v2', 'm2', '09:30', 'Vali')]);
    await poll(D);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('Vali came · 09:30', 'ok');
    expect(state.hooks.render).toHaveBeenCalledTimes(1);
    expect(document.getElementById('bell-badge').textContent).toBe('1');
    await poll(D);   /* the same answer again: nothing new */
    expect(toast).toHaveBeenCalledTimes(1);
    expect(state.hooks.render).toHaveBeenCalledTimes(1);
  });

  it('a check-in made on this device is not toasted or redrawn by the poll again (no double render)', async () => {
    await start(day('2026-03-10'));
    N.noteLocalCheckin('m2');
    await poll(day('2026-03-10', [visit('v2', 'm2', '09:30', 'Vali')]));
    expect(toast).not.toHaveBeenCalled();
    expect(state.hooks.render).not.toHaveBeenCalled();
    expect(document.getElementById('bell-badge').hidden).toBe(true);   /* it is in the list but not unread */
  });

  it('the local mark expires: the same member later is an outside arrival', async () => {
    await start(day('2026-03-10'));
    N.noteLocalCheckin('m2');
    await vi.advanceTimersByTimeAsync(91000);   /* LOCAL_MS is 90 s */
    await poll(day('2026-03-10', [visit('v2', 'm2', '10:30', 'Vali')]));
    expect(toast).toHaveBeenCalledWith('Vali came · 10:30', 'ok');
  });

  it('a refused arrival is a warning toast with the reason', async () => {
    await start(day('2026-03-10'));
    await poll(day('2026-03-10', [], [{ id: 'd1', time: '10:00', reason: 'frozen', member: { id: 'm3', name: 'Sardor', image: null } }]));
    expect(toast).toHaveBeenCalledWith('Sardor came \u2014 not let in: denied:frozen', 'err');
  });

  it('a burst shows at most 3 toasts (the bell lists them all) and one redraw', async () => {
    await start(day('2026-03-10'));
    await poll(day('2026-03-10', [1, 2, 3, 4, 5].map((n) => visit('v' + n, 'm' + n, '09:0' + n, 'P' + n))));
    expect(toast).toHaveBeenCalledTimes(3);
    expect(state.hooks.render).toHaveBeenCalledTimes(1);
    expect(document.getElementById('bell-badge').textContent).toBe('5');
  });

  it('does not redraw on other pages', async () => {
    await start(day('2026-03-10'));
    state.ui.route = { page: 'finance', id: null };
    await poll(day('2026-03-10', [visit('v1', 'm1', '09:00')]));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(state.hooks.render).not.toHaveBeenCalled();
  });
});

describe('notify.js: the day changes', () => {
  it('starts over: the new day\'s first poll only remembers, and yesterday\'s unread are dropped', async () => {
    await start(day('2026-03-10'));
    await poll(day('2026-03-10', [visit('v1', 'm1', '23:50')]));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(document.getElementById('bell-badge').textContent).toBe('1');
    toast.mockClear(); state.hooks.render.mockClear();
    /* midnight: a new date, and a visit of the new day that the first poll must not announce */
    await poll(day('2026-03-11', [visit('v9', 'm9', '00:05', 'Early')]));
    expect(toast).not.toHaveBeenCalled();
    expect(state.hooks.render).not.toHaveBeenCalled();
    expect(document.getElementById('bell-badge').hidden).toBe(true);
    /* and after that, normal again */
    await poll(day('2026-03-11', [visit('v9', 'm9', '00:05', 'Early'), visit('v10', 'm10', '00:30', 'Next')]));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('Next came · 00:30', 'ok');
  });
});

describe('notify.js: who is polled', () => {
  it('a member (not staff) never polls and sees no bell', async () => {
    state.session.user = { id: 'u2', username: 'ali', role: 'member' };
    N.syncNotify();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(api.get).not.toHaveBeenCalled();
    expect(document.getElementById('bell-btn').hidden).toBe(true);
  });

  it('signing out stops the polling and hides the bell', async () => {
    await start(day('2026-03-10'));
    state.session.user = null;
    N.syncNotify();
    api.get.mockClear();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(api.get).not.toHaveBeenCalled();
    expect(document.getElementById('bell-btn').hidden).toBe(true);
  });

  it('a failed poll is silent and the next round tries again', async () => {
    await start(day('2026-03-10'));
    api.get.mockRejectedValueOnce(new Error('offline'));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toast).not.toHaveBeenCalled();
    await poll(day('2026-03-10', [visit('v1', 'm1', '09:00')]));
    expect(toast).toHaveBeenCalledTimes(1);
  });
});
