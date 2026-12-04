import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { GYM, prepareHashes, fresh, signInAs, ADMIN_PW } from './_helpers.js';

/* u_admin = admin, u_owner = owner ('boss'), u_owner2 = a second owner. Sign in with signInAs(). */
let hash;
beforeAll(async () => { hash = (await prepareHashes()).adminHash; });
beforeEach(() => {
  fresh();
  const mk = (id, username, role) => { GYM.S().users[id] = { id, username, password: hash, role, created_at: '2026-01-01T00:00:00' }; };
  mk('u_owner', 'Boss', 'owner'); mk('u_owner2', 'chief', 'owner');
  GYM.loadState(GYM.S());
  signInAs('u_owner');
});
const audit = (action, detail, by) => GYM.S().audit['a' + Math.random()] = { id: 'a' + Math.random(), d: '2026-03-10', action, detail, created_at: '2026-03-10T12:00:00', by };
const fill = () => {
  const rows = [
    ['CHECK_IN', 'Ali', 'admin'], ['CHECK_IN', 'Vali', 'Boss'], ['LOGIN_FAILED', 'Username: boss', 'anonymous'],
    ['LOGIN_FAILED', 'Username: BOSS', 'anonymous'], ['LOGIN_FAILED', 'Username: Chief', 'anonymous'], ['LOGIN_FAILED', 'Username: nobody', 'anonymous'],
    ['OWNER_PROMOTED', 'Boss', 'system'], ['PASSWORD_RESET', 'Boss (ADMIN_PASSWORD)', 'server'], ['PASSWORD_RESET', 'admin', 'admin'],
    ['USER_ADDED', 'x (owner)', 'admin'], ['ROLE_CHANGED', 'x: admin to owner', 'admin'], ['CHECK_IN', 'chief', 'admin']
  ];
  rows.forEach((r) => audit(...r));
  GYM.loadState(GYM.S());
};

describe('owner is staff', () => {
  it('passes the staff and admin checks and can sign in', async () => {
    expect(GYM.isStaff(GYM.me())).toBe(true);
    expect(GYM.isOwner(GYM.me())).toBe(true);
    expect(() => GYM.requireStaff()).not.toThrow();
    expect(() => GYM.requireStaff()).not.toThrow();
    expect(() => GYM.listUsers()).not.toThrow();
    GYM.logout();
    expect((await GYM.login('boss', ADMIN_PW)).role).toBe('owner');
    expect(GYM.restoreSession('u_owner')).toBeTruthy();
  });
  it('an admin is not an owner', () => {
    signInAs('u_admin');
    expect(GYM.isOwner(GYM.me())).toBe(false);
  });
});

describe('hidden from admins', () => {
  it('listUsers: an owner sees everyone, an admin sees no owner', () => {
    expect(GYM.listUsers().map((u) => u.username).sort()).toEqual(['Boss', 'admin', 'chief']);
    signInAs('u_admin');
    expect(GYM.listUsers().map((u) => u.username)).toEqual(['admin']);
  });
  it('rolesFor: owner may hand out admin and owner, admin only admin', () => {
    expect(GYM.rolesFor(GYM.me())).toEqual(['admin', 'owner']);
    signInAs('u_admin');
    expect(GYM.rolesFor(GYM.me())).toEqual(['admin']);
    expect(GYM.rolesFor({ role: 'member' })).toEqual([]);
  });
  it('an admin gets "User not found." on every action aimed at an owner', async () => {
    signInAs('u_admin');
    expect(() => GYM.setRole('u_owner', 'admin')).toThrow('User not found.');
    expect(() => GYM.deleteUser('u_owner')).toThrow('User not found.');
    await expect(GYM.resetPassword('u_owner', 'newpass12345')).rejects.toThrow('User not found.');
    /* the same answer as for an account that does not exist */
    expect(() => GYM.setRole('nope', 'admin')).toThrow('User not found.');
    expect(GYM.S().users.u_owner.role).toBe('owner');
    expect(GYM.S().users.u_owner).toBeTruthy();
  });
  it('an admin cannot assign the owner role (add or change)', async () => {
    signInAs('u_admin');
    await expect(GYM.addUser({ username: 'sneaky', password: 'abcd123456', role: 'owner' })).rejects.toThrow('Choose a valid role.');
    const b = await GYM.addUser({ username: 'bob', password: 'abcd123456', role: 'admin' });
    expect(() => GYM.setRole(b.id, 'owner')).toThrow('Choose a valid role.');
    expect(GYM.S().users[b.id].role).toBe('admin');
  });
  it('an owner manages everyone and can hand out owner', async () => {
    const b = await GYM.addUser({ username: 'bob', password: 'abcd123456', role: 'owner' });
    expect(GYM.S().users[b.id].role).toBe('owner');
    GYM.setRole('u_admin', 'owner');
    GYM.setRole('u_admin', 'admin');
    await GYM.resetPassword('u_owner2', 'newpass12345');
    GYM.deleteUser('u_owner2');
    expect(GYM.S().users.u_owner2).toBeUndefined();
  });
});

describe('last owner and last staff', () => {
  it('the last owner cannot demote themselves; with two owners one may step down', () => {
    GYM.setRole('u_owner', 'admin');                       /* two owners were there: fine */
    signInAs('u_owner2');
    expect(() => GYM.setRole('u_owner2', 'admin')).toThrow('The last owner cannot be demoted.');
    expect(GYM.S().users.u_owner2.role).toBe('owner');
  });
  it('the last owner cannot be deleted (an owner cannot delete themselves; only owners can reach an owner)', () => {
    expect(() => GYM.deleteUser('u_owner')).toThrow('You cannot delete your own account.');
    GYM.deleteUser('u_owner2');
    expect(() => GYM.deleteUser('u_owner')).toThrow('You cannot delete your own account.');
    expect(GYM.S().users.u_owner).toBeTruthy();
  });
  it('the system always keeps one staff account, and a member role is not assignable', () => {
    GYM.deleteUser('u_owner2'); GYM.deleteUser('u_admin');
    expect(GYM.values('users')).toHaveLength(1);
    expect(() => GYM.setRole('u_owner', 'member')).toThrow('Choose a valid role.');
    expect(() => GYM.setRole('u_owner', 'admin')).toThrow('The last owner cannot be demoted.');
  });
});

describe('audit log filtering', () => {
  it('an owner sees every row', () => {
    fill();
    expect(GYM.listAudit()).toHaveLength(12);
  });
  it('an admin does not see owner rows, owner login failures, the promotion or account changes naming an owner', () => {
    fill();
    signInAs('u_admin');
    const seen = GYM.listAudit().map((r) => r.action + '|' + r.detail + '|' + r.by);
    expect(seen.sort()).toEqual([
      'CHECK_IN|Ali|admin', 'CHECK_IN|chief|admin',        /* a MEMBER named like an owner is not hidden */
      'LOGIN_FAILED|Username: nobody|anonymous', 'PASSWORD_RESET|admin|admin'
    ].sort());
  });
  it('a demoted owner stops hiding rows', () => {
    fill();
    GYM.setRole('u_owner', 'admin');
    signInAs('u_admin');
    expect(GYM.listAudit().some((r) => r.by === 'Boss')).toBe(true);
    expect(GYM.listAudit().some((r) => r.detail === 'Username: boss')).toBe(true);
    expect(GYM.listAudit().some((r) => r.detail === 'Username: Chief')).toBe(false);
  });
  it('a member cannot read it at all', () => {
    GYM.S().users.u_m = { id: 'u_m', username: 'm', password: hash, role: 'member', client: 'c' };
    GYM.S().clients.c = { id: 'c', name: 'C' };
    GYM.loadState(GYM.S());
    signInAs('u_m');
    expect(() => GYM.listAudit()).toThrow('Only staff can do this.');
  });
});

describe('backup and restore', () => {
  it('are owner-only', () => {
    expect(() => GYM.exportBackup()).not.toThrow();
    signInAs('u_admin');
    expect(() => GYM.exportBackup()).toThrow('Only an owner can do this.');
    expect(() => GYM.restoreBackup('{}')).toThrow('Only an owner can do this.');
  });
  it('restoring a backup made before owners existed promotes the restoring owner\'s account in it', () => {
    const old = JSON.stringify({ app: 'gym-manager-pro', tables: { users: { x: { id: 'x', username: 'BOSS', password: 'p', role: 'admin' } } } });
    expect(GYM.restoreBackup(old)).toEqual({ loggedOut: true });
    expect(GYM.S().users.x.role).toBe('owner');
  });
  it('refuses a backup that has no owner and no account of the restoring owner', () => {
    const old = JSON.stringify({ app: 'gym-manager-pro', tables: { users: { x: { id: 'x', username: 'other', password: 'p', role: 'admin' } } } });
    expect(() => GYM.restoreBackup(old)).toThrow('The backup has no owner account.');
    expect(GYM.S().users.u_owner).toBeTruthy();
  });
});

describe('owner login failures with a repeat count', () => {
  it('an admin does not see "Username: <owner> (N attempts)", but sees other folded failures', () => {
    audit('LOGIN_FAILED', 'Username: Boss (3 attempts)', 'anonymous');
    audit('LOGIN_FAILED', 'Username: chief (1 attempt)', 'anonymous');
    audit('LOGIN_FAILED', 'Username: manager (4 attempts)', 'anonymous');
    GYM.loadState(GYM.S());
    signInAs('u_admin');
    expect(GYM.listAudit().map((r) => r.detail)).toEqual(['Username: manager (4 attempts)']);
    signInAs('u_owner');
    expect(GYM.listAudit()).toHaveLength(3);
  });
});
