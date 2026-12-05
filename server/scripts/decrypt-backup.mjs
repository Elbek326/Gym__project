/* Decrypts a weekly backup from the Telegram channel (bek-sport-zaxira-YYYY-MM-DD.bsgb) into the JSON file that
   Settings -> "Restore" accepts.

   node scripts/decrypt-backup.mjs <file.bsgb> [out.json]

   The key is BACKUP_KEY (the same value as on Render): taken from the environment, or typed when asked (not shown).
   The output holds every member's data and the password hashes: keep it private and delete it after the restore. */
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { decryptBackup } from '../src/backupCrypto.js';
import { config } from '../src/config.js';

function askHidden(prompt) {
  let muted = false;
  const out = new Writable({ write(chunk, enc, cb) { if (!muted) process.stderr.write(chunk, enc); cb(); } });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) => {
    rl.question(prompt, (a) => { rl.close(); process.stderr.write('\n'); resolve(a); });
    muted = true;
  });
}

const [file, outArg] = process.argv.slice(2);
if (!file) { console.error('Usage: node scripts/decrypt-backup.mjs <file.bsgb> [out.json]'); process.exit(2); }
const out = outArg || file.replace(/\.bsgb$/i, '') + '.json';
try {
  const key = config.backupKey || await askHidden('BACKUP_KEY: ');
  const text = await decryptBackup(await readFile(file), key);
  JSON.parse(text);   /* a sanity check: it must be the backup JSON */
  await writeFile(out, text, { mode: 0o600 });
  console.error('Written: ' + out);
} catch (e) {
  console.error(e.message === 'wrong_key' ? 'Wrong key, or the file is damaged.' : e.message === 'not_a_backup' ? 'This is not a Bek Sport Gym backup file (.bsgb).' : 'Failed: ' + e.message);
  process.exit(1);
}
