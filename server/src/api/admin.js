import { Router, json } from 'express';
import { checkIdParam } from '../http.js';
import { call } from './call.js';
import { requireAdmin, requireOwner } from '../auth/middleware.js';
import { COOKIE, endAccess } from '../auth/sessions.js';
import { query } from '../db.js';
import { auditTable } from '../auditlog.js';
import { invalidateFaces } from '../faceCache.js';

/* admin and owner: staff accounts, sample data. Backup and restore: owner only. */
export const adminRouter = checkIdParam(Router());
adminRouter.use(requireAdmin);

/* a staff account as the browser may see it: never the password hash */
function account(u) { return { id: u.id, username: u.username, role: u.role, created_at: u.created_at }; }

adminRouter.get('/users', async (req, res) => {
  res.json(await call(req, (G) => G.listUsers().map(account)));
});
adminRouter.post('/users', async (req, res) => {
  const b = req.body || {};
  res.status(201).json(await call(req, async (G) => account(await G.addUser({ username: b.username, password: b.password, role: b.role }))));
});
adminRouter.put('/users/:id/role', async (req, res) => {
  await call(req, (G) => G.setRole(req.params.id, (req.body || {}).role));
  res.json({ ok: true });
});
adminRouter.post('/users/:id/password', async (req, res) => {
  await call(req, (G) => G.resetPassword(req.params.id, (req.body || {}).password));
  /* whoever knew the old password is signed out everywhere, and the account's Telegram links end (the caller's own
     session stays when an admin resets themselves) */
  await endAccess(req.params.id, req.params.id === req.user.id ? req.sessionToken : null);
  res.json({ ok: true });
});
adminRouter.delete('/users/:id', async (req, res) => {
  await call(req, (G) => G.deleteUser(req.params.id));
  res.json({ ok: true });
});

/* the whole database as one JSON file, same format as the artifact's backup (old backups restore here).
   It contains password hashes so accounts survive a restore: keep backup files private. */
adminRouter.get('/backup', requireOwner, async (req, res) => {
  /* the core keeps no audit rows in memory: the log is read from SQL (inside the queue, so no save runs meanwhile) */
  const b = await call(req, async (G) => G.exportBackup(await auditTable()));
  res.setHeader('Content-Disposition', `attachment; filename="${b.name}"`);
  res.type('application/json').send(b.text);
});

/* replaces the core tables with the backup's contents (see core.js replaceAll). Every session ends (sessions belong to the old
   users), so everybody, including the caller, signs in again. Faces and Telegram links of members that are still there
   are kept; those of members that are gone are removed with them. Weekly backups from Telegram also carry the faces: a face
   in the file is added for a member who has none now (an existing one is never overwritten, it may be newer).
   The 50 MB body parser sits here, after requireOwner (app.js skips this path), so an unsigned request is refused before any of its body is read. Body: { text: "<backup file contents>" } */
adminRouter.post('/backup/restore', requireOwner, json({ limit: '50mb' }), async (req, res) => {
  const text = String((req.body || {}).text || '');
  await call(req, (G) => {
    const r = G.restoreBackup(text);
    G.audit('BACKUP_RESTORED', 'Backup restored');   /* written in the same save as the restore */
    return r;
  });
  await restoreFaces(text);
  res.clearCookie(COOKIE, { path: '/' });
  invalidateFaces();   /* faces of members missing from the backup are gone: match against the new set at once */
  res.json({ ok: true, signedOut: true });
});

/* faces from a backup file made by the weekly job; never throws (the core restore has already succeeded) */
async function restoreFaces(text) {
  try {
    const faces = JSON.parse(text).faces;
    if (!Array.isArray(faces) || !faces.length) return;
    const rows = faces.filter((f) => f && typeof f.client === 'string' && Array.isArray(f.descriptors) && f.model === 'sface');
    for (let i = 0; i < rows.length; i += 200) {
      await query(`INSERT INTO faces (client, descriptors, learned, consent_at, created_by, model, updated_at, learned_at)
                   SELECT r.client, r.descriptors, COALESCE(r.learned, '[]'::jsonb), r.consent_at, COALESCE(r.created_by, ''), r.model,
                          COALESCE(r.updated_at, now()), r.learned_at
                     FROM jsonb_to_recordset($1::jsonb) AS r(client text, descriptors jsonb, learned jsonb, consent_at timestamp, created_by text, model text, updated_at timestamptz, learned_at timestamptz)
                    WHERE r.consent_at IS NOT NULL AND EXISTS (SELECT 1 FROM clients c WHERE c.id = r.client)
                   ON CONFLICT (client) DO NOTHING`, [JSON.stringify(rows.slice(i, i + 200))]);
    }
  } catch (e) { console.error('Restoring faces failed:', e.message); }
}

adminRouter.post('/sample', async (req, res) => {
  res.status(201).json({ members: await call(req, (G) => G.loadSample()) });
});
adminRouter.delete('/sample', async (req, res) => {
  res.json({ removed: await call(req, (G) => G.removeSample()) });
});
