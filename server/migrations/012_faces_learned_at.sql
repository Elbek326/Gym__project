-- HOW TO ROLL BACK: ALTER TABLE faces DROP COLUMN learned_at; then DELETE FROM schema_migrations WHERE name = '012_faces_learned_at.sql';
-- Cost: the once-a-day limit on learned views restarts for every member (no data of the gym is lost).
-- 012: when the last self-learned view was accepted for this member. The server accepts at most one learned view
-- per member per 24 hours (src/api/faces.js), so one wrong or hostile day cannot flood the stored views.

ALTER TABLE faces ADD COLUMN learned_at TIMESTAMPTZ;
