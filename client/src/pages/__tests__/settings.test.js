// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() }, qs: () => '', enc: encodeURIComponent, net: {} }));

let api, S, D, state;
beforeEach(async () => {
  vi.resetModules();
  ({ api } = await import('../../api.js'));
  state = await import('../../state.js');
  S = await import('../settings.js');
  D = await import('../daily.js');
  state.session.user = { id: 'u', username: 'admin', role: 'admin' };
});
afterEach(() => { document.body.innerHTML = ''; });

describe('Settings: gym settings (day-pass price)', () => {
  it('staff see the day-pass price field with the stored value', async () => {
    api.get.mockResolvedValue({ day_pass_price: 45000 });
    const data = await S.loadSettings();
    expect(api.get).toHaveBeenCalledWith('/api/settings');
    expect(api.get).not.toHaveBeenCalledWith('/api/telegram/status');   /* the Telegram card is the owner's */
    document.body.innerHTML = S.pSettings(data);
    expect(document.getElementById('f_set_day_pass').value).toBe('45000');
    expect(document.querySelector('[data-act="saveGymSettings"]')).not.toBeNull();
  });

  it('a member never asks the server and sees no gym card', async () => {
    state.session.user = { id: 'u2', username: 'ali', role: 'member' };
    expect(S.loadSettings()).toBeNull();
    document.body.innerHTML = S.pSettings(null);
    expect(document.getElementById('f_set_day_pass')).toBeNull();
    expect(document.querySelector('[data-act="setLang"]')).not.toBeNull();
  });

  it('an owner gets the Telegram card as well', async () => {
    state.session.user = { id: 'u3', username: 'boss', role: 'owner' };
    api.get.mockImplementation(async (p) => (p === '/api/settings' ? { day_pass_price: 30000 } : p === '/api/telegram/status' ? { token: false, channel: false, cron: false, webhook_secret: false, last: {} } : null));
    document.body.innerHTML = S.pSettings(await S.loadSettings());
    expect(document.getElementById('f_set_day_pass')).not.toBeNull();
    expect(document.body.textContent).toContain('Telegram reports');
  });

  it('a failed read of the settings leaves the rest of the page working', async () => {
    api.get.mockRejectedValue(new Error('down'));
    document.body.innerHTML = S.pSettings(await S.loadSettings());
    expect(document.getElementById('f_set_day_pass')).toBeNull();
    expect(document.querySelector('[data-act="setMode"]')).not.toBeNull();
  });
});

describe('Day pass form starts with the gym price', () => {
  beforeEach(() => { document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div>'; });
  afterEach(() => { state.modals.splice(0).forEach((w) => w.remove()); });

  it('uses the price from Settings', async () => {
    api.get.mockResolvedValue({ day_pass_price: 45000 });
    await D.openDayPass();
    expect(document.getElementById('f_amount').value).toBe('45000');
  });

  it('falls back to the built-in 30000 when the settings cannot be read', async () => {
    api.get.mockRejectedValue(new Error('down'));
    await D.openDayPass();
    expect(document.getElementById('f_amount').value).toBe('30000');
  });
});
