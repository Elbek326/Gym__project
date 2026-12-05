import { createHash, timingSafeEqual } from 'node:crypto';
import GYM from '../../../client/src/core/gym.js';

/* constant-time compare of two secrets: both sides are hashed first so the lengths are equal and nothing leaks */
export function sameSecret(a, b) {
  const h = (x) => createHash('sha256').update(String(x)).digest();
  return timingSafeEqual(h(a), h(b));
}

/* a real hash to compare against when the username does not exist, so a wrong username and a wrong password take the
   same time and an attacker cannot tell which usernames exist (sign-in form and the Telegram Mini App form) */
let dummyHash = null;
export async function dummy() { return dummyHash || (dummyHash = await GYM.hashPassword('not-a-real-password')); }
