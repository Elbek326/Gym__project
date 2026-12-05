import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { GYM, prepareHashes, fresh, signOut, addMemberUser, ADMIN_PW, auditActions } from './_helpers.js';

beforeAll(prepareHashes);
beforeEach(() => fresh({ signedIn: false }));

describe('password hashing', () => {
  it('produces a salted pbkdf2_sha256 string that verifies only the right password', async () => {
    const h1 = await GYM.hashPassword('s3cret');
    const h2 = await GYM.hashPassword('s3cret');
    expect(h1).toMatch(/^pbkdf2_sha256\$150000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain('s3cret');
    expect(await GYM.verifyPassword('s3cret', h1)).toBe(true);
    expect(await GYM.verifyPassword('S3cret', h1)).toBe(false);
  });
  it('a stored value that is not a hash never verifies', async () => {
    expect(await GYM.verifyPassword('admin123', 'admin123')).toBe(false);
    expect(await GYM.verifyPassword('', undefined)).toBe(false);
  });
});

describe('changeOwnPassword', () => {
  beforeEach(() => { GYM.setSessionUser('u_admin'); });

  it('requires a signed-in user', async () => {
    signOut();
    await expect(GYM.changeOwnPassword(ADMIN_PW, 'newpassword1', 'newpassword1')).rejects.toThrow('Please sign in first.');
  });
  it('rejects a wrong current password, a short or mismatching new one', async () => {
    await expect(GYM.changeOwnPassword('wrong', 'newpassword1', 'newpassword1')).rejects.toThrow('Current password is wrong.');
    await expect(GYM.changeOwnPassword(ADMIN_PW, 'abc', 'abc')).rejects.toThrow('New password must be at least 10 characters.');
    await expect(GYM.changeOwnPassword(ADMIN_PW, 'newpassword1', 'newpassword2')).rejects.toThrow('The new passwords do not match.');
    expect(await GYM.verifyPassword(ADMIN_PW, GYM.S().users.u_admin.password)).toBe(true);
  });
  it('changes the password and audits it without the password', async () => {
    await GYM.changeOwnPassword(ADMIN_PW, 'newpassword1', 'newpassword1');
    const h = GYM.S().users.u_admin.password;
    expect(await GYM.verifyPassword('newpassword1', h)).toBe(true);
    expect(await GYM.verifyPassword(ADMIN_PW, h)).toBe(false);
    expect(GYM.values('audit').find((a) => a.action === 'PASSWORD_CHANGED').detail).toBe('admin');
  });
});

describe('user management', () => {
  beforeEach(() => { GYM.setSessionUser('u_admin'); });

  it('addUser validates username format, uniqueness (case-insensitive), password and role', async () => {
    await expect(GYM.addUser({ username: 'a', password: 'abcd123456', role: 'admin' })).rejects.toThrow('Username: 3 to 30 letters, digits, dots, dashes or underscores.');
    await expect(GYM.addUser({ username: 'bad name', password: 'abcd123456', role: 'admin' })).rejects.toThrow('Username: 3 to 30');
    await expect(GYM.addUser({ username: 'ADMIN', password: 'abcd123456', role: 'admin' })).rejects.toThrow('That username is taken.');
    await expect(GYM.addUser({ username: 'boss', password: 'abc', role: 'admin' })).rejects.toThrow('Password must be at least 10 characters.');
    await expect(GYM.addUser({ username: 'boss', password: 'abcd123456', role: 'trainer' })).rejects.toThrow('Choose a valid role.');
    await expect(GYM.addUser({ username: 'boss', password: 'abcd123456', role: 'member' })).rejects.toThrow('Choose a valid role.');
    expect(GYM.values('users')).toHaveLength(1);
  });
  it('addUser creates an admin whose password is hashed; listUsers hides member logins', async () => {
    const u = await GYM.addUser({ username: 'Boss', password: 'abcd123456', role: 'admin' });
    expect(u.password).toMatch(/^pbkdf2_sha256\$/);
    addMemberUser('c1', 'zed');
    expect(GYM.listUsers().map((x) => x.username)).toEqual(['admin', 'Boss'].sort((a, b) => a.localeCompare(b)));
  });
  it('an admin cannot delete themselves; another admin can be deleted', async () => {
    const b = await GYM.addUser({ username: 'boss', password: 'abcd123456', role: 'admin' });
    expect(() => GYM.deleteUser('u_admin')).toThrow('You cannot delete your own account.');
    GYM.deleteUser(b.id);
    expect(GYM.values('users')).toHaveLength(1);
    expect(() => GYM.deleteUser(b.id)).toThrow('User not found.');
  });
  it('the last admin cannot be demoted (the only other role is "member", which is not assignable)', () => {
    expect(() => GYM.setRole('u_admin', 'member')).toThrow('Choose a valid role.');
    expect(() => GYM.setRole('u_admin', 'trainer')).toThrow('Choose a valid role.');
    expect(GYM.S().users.u_admin.role).toBe('admin');
    expect(() => GYM.setRole('nope', 'admin')).toThrow('User not found.');
  });
  it('member logins cannot be managed from the user list', () => {
    const id = addMemberUser('c1', 'zed');
    expect(() => GYM.deleteUser(id)).toThrow('User not found.');
    expect(() => GYM.setRole(id, 'admin')).toThrow('User not found.');
  });
  it('resetPassword sets a new hash', async () => {
    const b = await GYM.addUser({ username: 'boss', password: 'abcd123456', role: 'admin' });
    await expect(GYM.resetPassword(b.id, 'xy')).rejects.toThrow('Password must be at least 10 characters.');
    await GYM.resetPassword(b.id, 'newpass12345');
    expect(await GYM.verifyPassword('newpass12345', GYM.S().users[b.id].password)).toBe(true);
    await expect(GYM.resetPassword('nope', 'newpass12345')).rejects.toThrow('User not found.');
  });
});

describe('member login creation (createClient)', () => {
  beforeEach(() => { GYM.setSessionUser('u_admin'); });

  it('creates a hashed member account linked to the new member', async () => {
    const c = await GYM.createClient({ name: 'Ali', login: ' ali.k ', password: 'pass1234' });
    const u = GYM.values('users').find((x) => x.role === 'member');
    expect(u).toMatchObject({ username: 'ali.k', client: c.id });
    expect(u.password).toMatch(/^pbkdf2_sha256\$/);
    expect(JSON.stringify(GYM.values('audit'))).not.toContain('pass1234');
    expect(GYM.memberLogin(c.id).username).toBe('ali.k');
    expect(JSON.stringify(GYM.memberLogin(c.id))).not.toContain('pbkdf2');
    expect(auditActions()).toContain('MEMBER_LOGIN_CREATED');
  });
  it('the new member password verifies', async () => {
    await GYM.createClient({ name: 'Ali', login: 'ali', password: 'pass1234' });
    const u = GYM.values('users').find((x) => x.role === 'member');
    expect(await GYM.verifyPassword('pass1234', u.password)).toBe(true);
    expect(u.username).toBe('ali');
  });
  it('requires login and password together', async () => {
    await expect(GYM.createClient({ name: 'A', login: 'alik' })).rejects.toThrow('Password is required to create a login.');
    await expect(GYM.createClient({ name: 'A', password: 'pass1234' })).rejects.toThrow('Login is required when a password is set.');
    await expect(GYM.createClient({ name: 'A', login: 'alik', password: 'abc' })).rejects.toThrow('Password must be at least 8 characters.');
    expect(GYM.values('clients')).toHaveLength(0);
  });
  it('usernames are unique across ALL users, ignoring case', async () => {
    await expect(GYM.createClient({ name: 'A', login: 'Admin', password: 'pass1234' })).rejects.toThrow('That username is taken.');
    await GYM.createClient({ name: 'A', login: 'Ali', password: 'pass1234' });
    await expect(GYM.createClient({ name: 'B', login: 'aLi', password: 'pass1234' })).rejects.toThrow('That username is taken.');
    expect(GYM.values('clients')).toHaveLength(1);
    await expect(GYM.addUser({ username: 'ALI', password: 'abcd123456', role: 'admin' })).rejects.toThrow('That username is taken.');
  });
  it('rejects a bad username format', async () => {
    await expect(GYM.createClient({ name: 'A', login: 'a b', password: 'pass1234' })).rejects.toThrow('Username: 3 to 30');
  });
});
