-- HOW TO ROLL BACK: DROP TABLE tg_reminders, tg_chats, tg_links; then DELETE FROM schema_migrations WHERE name = '008_telegram.sql';
-- Cost: every member's Telegram link and the report chats are removed; members sign in to the bot again. Roll back 011 first.
-- 008: the Telegram bot for members (clients).
-- tg_links: which Telegram account is signed in as which MEMBER account. One Telegram user = one member account
--   (re-linking replaces the row). chat_id is where the bot writes (a private chat: same number as the user id).
--   active = false after Telegram answered 403 (the user blocked the bot): nothing is sent until they come back.
--   Removed with the account (ON DELETE CASCADE), and by a backup restore (which replaces every account).
-- tg_chats: groups and channels the bot was added to, seen through the webhook. "Find channels" falls back to it
--   while a webhook is set (getUpdates then answers 409).
-- tg_reminders: subscription reminders already sent, so each is sent once: (member account, subscription, kind).

CREATE TABLE tg_links (
  tg_user_id  BIGINT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id     BIGINT NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT true,
  linked_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX tg_links_user ON tg_links (user_id);

CREATE TABLE tg_chats (
  chat_id  BIGINT PRIMARY KEY,
  title    TEXT NOT NULL DEFAULT '',
  type     TEXT NOT NULL,
  seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tg_reminders (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sub_id   TEXT NOT NULL,
  kind     TEXT NOT NULL,            -- days_3 | days_0 | sessions_2 | sessions_0 | ended
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, sub_id, kind)
);
