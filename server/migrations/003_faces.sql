-- HOW TO ROLL BACK: DROP TABLE faces; then DELETE FROM schema_migrations WHERE name = '003_faces.sql';
-- Cost: every enrolled face is deleted and members must enrol again (faces are not part of the core backup file).
-- Run the later face migrations' rollbacks first (005, 006, 012), or drop the table and skip them.
-- 003: face check-in. Only face descriptors are kept (128 numbers per shot, computed in the browser),
-- never the camera images. Biometric data: stored only with the member's consent, removed with the member,
-- and not part of backup files (the backup is the core's tables only).

CREATE TABLE faces (
  client       TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  descriptors  JSONB NOT NULL,                     -- [[128 numbers], ...], 1 to 5 shots
  consent_at   TIMESTAMP NOT NULL,                 -- Asia/Tashkent time the staff confirmed consent
  created_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
