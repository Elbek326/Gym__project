import { run } from '../core.js';
import { HttpError } from '../http.js';

/* the core's rule errors carry a stable `code` (AppError in client/src/core/gym.js); the message is only text for people.
   The HTTP status comes from the code, anything not listed here (validation, the check-in refusals...) is 400. */
const STATUS = { sign_in: 401, forbidden: 403, not_found: 404 };

/* nobody but an owner may learn that an owner exists: in every answer to anyone else, the author name ("by") of
   anything an owner recorded (payments, income, sales, ...) is blanked. The audit log already drops those rows
   (core listAudit). Works on the plain copy, so the records themselves are untouched. */
export function hideOwnerNames(G, out) {
  const me = G.me();
  if (!out || (me && G.isOwner(me))) return out;
  const owners = new Set(G.values('users').filter((u) => G.isOwner(u)).map((u) => u.username.toLowerCase()));
  if (!owners.size) return out;
  (function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) {
        if (k === 'by' && typeof v[k] === 'string' && owners.has(v[k].toLowerCase())) v[k] = '';
        else walk(v[k]);
      }
    }
  })(out);
  return out;
}

/* runs a core function for the signed-in user and returns a plain copy of the result.
   The copy is made inside the queue, before the next request can change the records. */
export async function call(req, fn) {
  try {
    return await run(req.user ? req.user.id : null, async (G) => {
      const out = await fn(G);
      return out === undefined ? null : hideOwnerNames(G, JSON.parse(JSON.stringify(out)));
    });
  } catch (err) {
    if (err && err.name === 'AppError') {
      const e = new HttpError(STATUS[err.code] || 400, err.message);
      e.code = err.code;   /* callers that care (the check-in route) read the reason from the code, not the text */
      throw e;
    }
    throw err;
  }
}
