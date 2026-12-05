// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { pDashboard } from '../dashboard.js';
import { session } from '../../state.js';

const EVIL = '<img src=x onerror=alert(1)>';
const data = (over) => ({
  counts: { total: 12, active: 8, frozen: 1, expired: 3 },
  today: '2026-03-10',
  todays: [{ id: 'v1', visit_time: '09:15', member: { id: 'm1', name: 'Ali Valiyev', image: null }, remaining: 4, sub_type: 'sessions' }],
  expiring: [{ id: 'e1', member: { id: 'm2', name: 'Vali', image: null }, label: '3 days left' }],
  month: { revenue: 1234567, expenses: 200000 },
  debt: 50000,
  series: [1, 2, 0, 3, 4, 2, 5].map((v, i) => ({ d: '2026-03-0' + (i + 4), label: '0' + (i + 4), value: v })),
  members_total: 12,
  has_sample: false,
  ...over
});
const render = (D) => { document.body.innerHTML = '<div id="view">' + pDashboard(D) + '</div>'; return document.getElementById('view'); };

beforeEach(() => { session.user = { id: 'u1', username: 'admin', role: 'admin' }; });

describe('dashboard page (smoke)', () => {
  it('renders the tiles, both lists and the chart without throwing', () => {
    const v = render(data());
    expect(v.querySelectorAll('.tile')).toHaveLength(8);
    expect(v.textContent).toContain('12');
    expect(v.textContent).toContain('Ali Valiyev');
    expect(v.textContent).toContain('3 days left');
    expect(v.textContent).toContain('1\u00a0234\u00a0567');   /* money, grouped */
    expect(v.querySelector('svg.chart')).not.toBeNull();
    expect(v.querySelector('[data-act="open"][data-id="m2"]')).not.toBeNull();
  });

  it('escapes names and labels that carry HTML', () => {
    const D = data();
    D.todays[0].member.name = EVIL;
    D.expiring[0].label = '<script>alert(1)</script>';
    D.expiring[0].member.name = '"><b>x</b>';
    const v = render(D);
    expect(v.querySelector('img')).toBeNull();
    expect(v.querySelector('script')).toBeNull();
    expect(v.innerHTML).not.toContain('<img');
    expect(v.textContent).toContain(EVIL);   /* shown as text */
    expect(v.textContent).toContain('<script>alert(1)</script>');
  });

  it('escapes a hostile member id in the data attributes', () => {
    const D = data();
    D.expiring[0].member.id = '"><img src=x>';
    const v = render(D);
    expect(v.querySelector('img')).toBeNull();
  });

  it('an empty gym shows the "your gym is empty" call to action instead of the lists', () => {
    const v = render(data({ members_total: 0, counts: { total: 0, active: 0, frozen: 0, expired: 0 }, todays: [], expiring: [] }));
    expect(v.textContent).toContain('Your gym is empty');
    expect(v.querySelector('[data-act="loadSample"]')).not.toBeNull();
    expect(v.textContent).toContain('No check-ins yet today');
    expect(v.textContent).toContain('Nothing is expiring');
  });

  it('a member without a plan left in a visit row does not break the page', () => {
    const D = data();
    D.todays[0].remaining = null;
    D.todays.push({ id: 'v2', visit_time: '10:00', member: null });   /* the member was deleted */
    expect(() => render(D)).not.toThrow();
  });
});
