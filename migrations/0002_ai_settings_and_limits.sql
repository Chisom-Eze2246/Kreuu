-- Per-room AI settings (like kreuu.org's agents / group permissions),
-- daily AI reply limits, and decision owners (like its Decision Ledger).
ALTER TABLE rooms ADD COLUMN ai_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE rooms ADD COLUMN ai_instructions TEXT NOT NULL DEFAULT '';
ALTER TABLE rooms ADD COLUMN daily_ai_limit INTEGER NOT NULL DEFAULT 50;
ALTER TABLE decisions ADD COLUMN owner TEXT;
-- Fast "AI replies today" counts, per room and across the whole deployment.
CREATE INDEX chat_messages_kind_created_idx ON chat_messages (kind, created_at);
