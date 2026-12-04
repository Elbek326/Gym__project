-- 012: when the last self-learned view was accepted for this member. The server accepts at most one learned view
-- per member per 24 hours (src/api/faces.js), so one wrong or hostile day cannot flood the stored views.

ALTER TABLE faces ADD COLUMN learned_at TIMESTAMPTZ;
