/* Encrypted backup files (.bsgb). Pure: no database, no network, so the decrypt script can use it on its own.

   file = "BSGB1" | salt (16) | iv (12) | tag (16) | ciphertext
   - the plain content is the backup JSON, gzipped;
   - AES-256-GCM (authenticated: a wrong key or a changed byte fails, it never yields garbage);
   - the key is scrypt(BACKUP_KEY, salt): a new random salt and iv for every file, so one passphrase is safe to reuse;
   - the magic is also bound in as additional authenticated data. */
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

export const MAGIC = Buffer.from('BSGB1');
export const MIN_KEY_LENGTH = 16;
const SALT = 16, IV = 12, TAG = 16;

const derive = (key, salt) => new Promise((resolve, reject) => {
  scrypt(String(key), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k)));
});

export const keyOk = (key) => typeof key === 'string' && key.length >= MIN_KEY_LENGTH;

/* text (the backup JSON) -> Buffer */
export async function encryptBackup(text, key) {
  if (!keyOk(key)) throw new Error('The backup key must be at least ' + MIN_KEY_LENGTH + ' characters.');
  const salt = randomBytes(SALT), iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', await derive(key, salt), iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(gzipSync(Buffer.from(String(text), 'utf8'))), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

/* Buffer -> text. Throws 'not_a_backup' (wrong file) or 'wrong_key' (wrong key or a damaged file). */
export async function decryptBackup(buf, key) {
  const head = MAGIC.length + SALT + IV + TAG;
  if (!Buffer.isBuffer(buf) || buf.length <= head || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('not_a_backup');
  const salt = buf.subarray(MAGIC.length, MAGIC.length + SALT);
  const iv = buf.subarray(MAGIC.length + SALT, MAGIC.length + SALT + IV);
  const tag = buf.subarray(MAGIC.length + SALT + IV, head);
  try {
    const d = createDecipheriv('aes-256-gcm', await derive(key, salt), iv);
    d.setAAD(MAGIC);
    d.setAuthTag(tag);
    return gunzipSync(Buffer.concat([d.update(buf.subarray(head)), d.final()])).toString('utf8');
  } catch {
    throw new Error('wrong_key');
  }
}
