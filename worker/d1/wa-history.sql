-- Historique de conversation Jarvis (par défaut pour tous les chats ; wa_chat_history = opt-out, enabled=0). Conservation sans limite : seul « historique off » efface. Idempotent. Appliquer : wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/wa-history.sql
CREATE TABLE IF NOT EXISTS wa_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_jid TEXT NOT NULL,
  wa_id TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  ts INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_history_chat_ts ON wa_history(chat_jid, ts);
CREATE TABLE IF NOT EXISTS wa_chat_history (
  chat_jid TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  enabled_at INTEGER NOT NULL,
  enabled_by TEXT NOT NULL DEFAULT ''
);
