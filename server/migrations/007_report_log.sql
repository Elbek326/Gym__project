-- HOW TO ROLL BACK: DROP TABLE report_log; then DELETE FROM schema_migrations WHERE name = '007_report_log.sql';
-- Cost: the server may send a Telegram report a second time (it no longer knows what it already sent).
-- 007: which Telegram reports were sent (or tried), so a report is never posted twice and a failed one is retried.
-- kind: daily | weekly | clients (scheduled, period = the day / the Monday_Sunday week) and manual_* (sent by hand).
-- status: sending (claimed, in flight) | sent | failed.

CREATE TABLE report_log (
  kind     TEXT NOT NULL,
  period   TEXT NOT NULL,
  status   TEXT NOT NULL,
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),   -- when it was claimed / last changed
  error    TEXT,
  PRIMARY KEY (kind, period)
);
