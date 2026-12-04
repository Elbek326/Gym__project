/* an error whose message is safe to show to the user (the error handler sends it as { error }) */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

/* the GYM core throws AppError for rule violations ("Only staff can do this.", "Member not found." ...):
   those messages are written for users, so they become 400s */
export function fromCoreError(err) {
  if (err && err.name === 'AppError') return new HttpError(400, err.message);
  return err;
}

/* every `:id` in a route is a record id made of letters, digits, _ and -. Anything else, and names that exist on every
   object (__proto__, constructor, toString...), is "not found" before it can reach the core's lookups by id. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export function validId(v) { return typeof v === 'string' && ID_RE.test(v) && !(v in Object.prototype) && v !== 'prototype'; }
export function checkIdParam(router) {
  router.param('id', (req, res, next, v) => (validId(v) ? next() : next(new HttpError(404, 'Not found'))));
  return router;
}
