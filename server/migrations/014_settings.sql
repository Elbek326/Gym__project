-- HOW TO ROLL BACK: DROP TABLE settings; then DELETE FROM schema_migrations WHERE name = '014_settings.sql';
-- Cost: the gym's own settings (today: the day-pass price) go back to the built-in defaults. The server needs the table: deploy older code first.
-- 014: gym settings the owner or an admin can change in Settings (K6). One row per setting: key -> JSON value.
-- A setting with no row has its built-in default (src/settings.js), so a new database works without any insert.
-- Like faces and the Telegram links it lives beside the core tables, so restoring a backup does not reset it.

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL DEFAULT ''
);
