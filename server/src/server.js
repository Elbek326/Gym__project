import { createApp } from './app.js';
import { config, describeConfig, validateConfig } from './config.js';
import { closePool } from './db.js';
import { warm } from './core.js';
import { runMigrations } from './migrate.js';
import { installProcessHandlers } from './obs.js';
import { applyEnvAdmin, applyEnvOwner, ensureFirstAdmin, revertAutoOwner } from './seed.js';

/* on every start: bring the database schema up to date, create the first admin on a brand-new database, and apply the
   ADMIN_* and OWNER_* accounts from the environment */
async function start() {
  validateConfig();
  for (const l of describeConfig()) console.log(l);
  await runMigrations((m) => console.log(m));
  const fromEnv = await applyEnvAdmin();
  if (fromEnv) console.log(`Admin from ADMIN_PASSWORD: ${fromEnv}. Sign in, then remove ADMIN_PASSWORD from the environment.`);
  const pw = await ensureFirstAdmin({ random: config.env === 'production' });
  if (pw) {
    console.log('================================================================');
    console.log(`First admin created.  Username: admin   Password: ${pw}`);
    console.log('Sign in and change it at once under "My Password". It is not shown again.');
    console.log('================================================================');
  }
  const envOwner = await applyEnvOwner();
  if (envOwner) console.log(`Owner from OWNER_PASSWORD: ${envOwner}. Sign in, then remove OWNER_PASSWORD from the environment.`);
  const back = await revertAutoOwner();
  if (back.length) console.log(`Back to admin: ${back.join(', ')} (the owner is its own account now).`);
  const server = createApp().listen(config.port, () => {
    console.log(`Bek Sport Gym: http://localhost:${config.port} (${config.env})`);
  });
  /* load the tables into memory now, in the background (not awaited: the server already answers, e.g. /api/health).
     If it fails, the first request that needs the data tries again. */
  warm().catch((err) => console.error('Warm-up load failed (the first request will retry):', err.message));
  async function shutdown() {
    server.close();
    await closePool();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

installProcessHandlers();

start().catch((err) => {
  console.error('Server could not start:', err.message);
  process.exit(1);
});
