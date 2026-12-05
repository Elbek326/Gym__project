// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { modals } from '../../state.js';
import { openModal, confirmBox } from '../modal.js';

/* happy-dom does no layout, so nothing "has a box": the focus trap only counts elements that do */
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}]);
  document.body.innerHTML = '<div id="app"><button id="opener">Open</button></div><div id="login"></div><div id="fcam"></div><div id="modal-root"></div>';
});
afterEach(() => {
  modals.splice(0).forEach((w) => w.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const form = (extra) => openModal({ title: 'Add', body: '<input name="a" id="first"><input name="b" id="second">', onSubmit: async () => true, ...extra });
const tab = (target, shiftKey = false) => {
  const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
};

describe('openModal', () => {
  it('opens a labelled dialog inside #modal-root and registers it', () => {
    const m = form();
    const dlg = document.querySelector('#modal-root [role="dialog"]');
    expect(dlg).not.toBeNull();
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(dlg.getAttribute('aria-label')).toBe('Add');
    expect(modals).toEqual([m.wrap]);
  });

  it('closes with the X, with Cancel, and by clicking the backdrop; each call to close runs onClose once', () => {
    const onClose = vi.fn();
    let m = form({ onClose });
    m.wrap.querySelector('header [data-close]').click();
    expect(document.querySelector('.modal-wrap')).toBeNull();
    expect(onClose).toHaveBeenCalledWith(false);
    m = form({ onClose });
    m.wrap.querySelector('footer [data-close]').click();
    expect(document.querySelector('.modal-wrap')).toBeNull();
    m = form({ onClose });
    m.wrap.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));   /* target is the backdrop itself */
    expect(modals).toHaveLength(0);
    m.close(false);
    expect(onClose).toHaveBeenCalledTimes(3);   /* the extra close() did nothing */
  });

  it('a successful submit closes with true; an AppError stays open and is shown; the result false keeps it open', async () => {
    const { default: G } = await import('../../core/gym.js');
    let result;
    let m = form({ onSubmit: async () => true, onClose: (r) => { result = r; } });
    m.form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe(true);
    expect(modals).toHaveLength(0);

    m = form({ onSubmit: async () => { throw new G.AppError('Name is required.'); } });
    m.form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(modals).toHaveLength(1);
    const err = m.wrap.querySelector('.form-error');
    expect(err.hidden).toBe(false);
    expect(err.textContent).toBe('Name is required.');
    m.close(false);

    m = form({ onSubmit: async () => false });
    m.form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(modals).toHaveLength(1);
  });
});

describe('focus', () => {
  it('moves into the first field, and goes back to the element that opened the dialog when it closes', async () => {
    const opener = document.getElementById('opener');
    opener.focus();
    expect(document.activeElement).toBe(opener);
    const m = form();
    await vi.advanceTimersByTimeAsync(30);
    expect(document.activeElement.id).toBe('first');
    m.close(false);
    expect(document.activeElement).toBe(opener);
  });

  it('does not steal focus back if the opener is gone from the page', () => {
    const opener = document.getElementById('opener');
    opener.focus();
    const m = form();
    opener.remove();
    expect(() => m.close(false)).not.toThrow();
  });
});

describe('inert: nothing behind the dialog can be reached', () => {
  it('the app, the login screen and the camera are inert while a dialog is open, and free again after', () => {
    const ids = ['app', 'login', 'fcam'];
    expect(ids.map((i) => document.getElementById(i).inert)).toEqual([false, false, false]);
    const m = form();
    expect(ids.map((i) => document.getElementById(i).inert)).toEqual([true, true, true]);
    m.close(false);
    expect(ids.map((i) => document.getElementById(i).inert)).toEqual([false, false, false]);
  });

  it('with two dialogs stacked only the top one is live; closing it frees the one under', () => {
    const a = form(), b = form({ title: 'Second' });
    expect(a.wrap.inert).toBe(true);
    expect(b.wrap.inert).toBe(false);
    expect(document.getElementById('app').inert).toBe(true);
    b.close(false);
    expect(a.wrap.inert).toBe(false);
    expect(document.getElementById('app').inert).toBe(true);
    a.close(false);
    expect(document.getElementById('app').inert).toBe(false);
  });
});

describe('Tab trap', () => {
  it('Tab on the last control wraps to the first, Shift+Tab on the first wraps to the last', () => {
    const m = form();
    const items = [...m.wrap.querySelectorAll('input, button')];
    const first = items[0], last = items[items.length - 1];
    last.focus();
    expect(tab(last).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    first.focus();
    expect(tab(first, true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('Tab in the middle is left to the browser', () => {
    const m = form();
    const mid = m.wrap.querySelector('#first');
    mid.focus();
    expect(tab(mid).defaultPrevented).toBe(false);
  });

  it('when focus is outside the dialog, Tab pulls it back in', () => {
    const m = form();
    document.getElementById('opener').focus();
    const e = tab(m.wrap.querySelector('#second'));
    expect(e.defaultPrevented).toBe(true);
    expect(m.wrap.contains(document.activeElement)).toBe(true);
  });

  it('other keys are ignored', () => {
    const m = form();
    const e = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    m.wrap.querySelector('#first').dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe('confirmBox', () => {
  it('resolves true on confirm and false on cancel', async () => {
    const p = confirmBox({ title: 'Delete?', text: 'Sure?', confirm: 'Delete', danger: true });
    document.querySelector('.modal-wrap form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(await p).toBe(true);
    const q = confirmBox({ title: 'Delete?', text: '<b>x</b>' });
    expect(document.querySelector('.modal p').innerHTML).toBe('&lt;b&gt;x&lt;/b&gt;');   /* text is escaped */
    document.querySelector('footer [data-close]').click();
    expect(await q).toBe(false);
  });
});
