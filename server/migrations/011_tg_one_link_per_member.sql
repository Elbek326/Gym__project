-- 011: one Telegram link per member account.
-- Several Telegram accounts could be linked to the same member (all of them got the member's messages). Now at most
-- one: linking a new Telegram account replaces the old link (the old chat is told, see src/tg/store.js saveLink).
-- Existing duplicates: the newest link is kept.

DELETE FROM tg_links a USING tg_links b
 WHERE a.user_id = b.user_id
   AND (a.linked_at < b.linked_at OR (a.linked_at = b.linked_at AND a.tg_user_id < b.tg_user_id));

ALTER TABLE tg_links ADD CONSTRAINT tg_links_user_unique UNIQUE (user_id);
DROP INDEX IF EXISTS tg_links_user;   -- the UNIQUE constraint has its own index
