-- HOW TO ROLL BACK: DROP TABLE login_failures; then DELETE FROM schema_migrations WHERE name = '010_login_failures.sql';
-- Cost: the count of failed sign-ins for unknown names is lost (no gym data). The server needs the table: deploy older code first.
-- 010: failed sign-ins for usernames that do NOT exist.
-- Before, each one became a core audit row (kept in memory for ever), so a script could grow memory and the audit log
-- without limit. Now they go here: not loaded into the core, no raw text (only salted hashes of the address and the
-- name, enough to count and to spot one source), and the daily cron deletes rows older than 30 days.

CREATE TABLE login_failures (
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip_hash    TEXT NOT NULL,
  name_hash  TEXT NOT NULL
);
CREATE INDEX login_failures_at ON login_failures (at);
