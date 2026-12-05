import { Router } from 'express';
import { requireStaff } from '../auth/middleware.js';
import { audit } from '../audit.js';
import { getSettings, saveSettings } from '../settings.js';

/* GET /api/settings  -> { day_pass_price }   staff (admin and owner) read it: the day-pass form starts with it
   PUT /api/settings { day_pass_price }       the same two roles change it; the change goes to the audit log
   Members never reach it (requireStaff). */
export const settingsRouter = Router();
settingsRouter.use(requireStaff);

settingsRouter.get('/', async (req, res) => {
  res.json(await getSettings());
});

settingsRouter.put('/', async (req, res) => {
  const { settings, changed } = await saveSettings(req.body, req.user.username);
  if (changed.length) await audit('SETTINGS_CHANGED', changed.join('; '), req.user.id);
  res.json(settings);
});
