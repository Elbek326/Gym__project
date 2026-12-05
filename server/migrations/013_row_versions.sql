-- HOW TO ROLL BACK: DROP TRIGGER <table>_bump_version ON <table>; for each of users, clients, subs, measurements, products,
-- expenses; DROP FUNCTION bump_row_version(); ALTER TABLE <table> DROP COLUMN version; for the same six tables; then
-- DELETE FROM schema_migrations WHERE name = '013_row_versions.sql';
-- Cost: nothing is lost, but the server can no longer detect a second writer: deploy the older code first.

-- 013: optimistic concurrency for the mutable core tables (K1).
-- The server keeps all rows in memory and writes changes back. If anything else changes a row meanwhile (an old instance
-- during a deploy, psql, a script), the server's next write of that row used to overwrite it silently (lost update).
-- Now every row has a `version`; the server writes `UPDATE ... WHERE id = $1 AND version = $2` and sets version + 1. If it
-- finds 0 rows, the row changed elsewhere: the whole save is rolled back, memory is reloaded and the job runs once more.
-- The trigger makes OTHER writers count too: an UPDATE that does not set `version` itself gets version + 1 automatically,
-- so a plain `UPDATE clients SET name = ...` in psql is noticed.
-- Append-only / append-mostly tables (visits, txns, sales, audit) have no version: the server only inserts rows there (it
-- changes a txn or sale only to unlink a deleted member), so INSERT ... ON CONFLICT is safe.

CREATE FUNCTION bump_row_version() RETURNS trigger AS $$
BEGIN
  IF NEW.version IS NOT DISTINCT FROM OLD.version THEN NEW.version := OLD.version + 1; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

ALTER TABLE users        ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE clients      ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subs         ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE measurements ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products     ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE expenses     ADD COLUMN version INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER users_bump_version        BEFORE UPDATE ON users        FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER clients_bump_version      BEFORE UPDATE ON clients      FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER subs_bump_version         BEFORE UPDATE ON subs         FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER measurements_bump_version BEFORE UPDATE ON measurements FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER products_bump_version     BEFORE UPDATE ON products     FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER expenses_bump_version     BEFORE UPDATE ON expenses     FOR EACH ROW EXECUTE FUNCTION bump_row_version();
