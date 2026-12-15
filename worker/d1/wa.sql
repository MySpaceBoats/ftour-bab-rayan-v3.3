-- Module WhatsApp (Jarvis). Idempotent. Appliquer : wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/wa.sql
CREATE TABLE IF NOT EXISTS wa_state (
  id INTEGER PRIMARY KEY CHECK (id=1),
  status TEXT NOT NULL DEFAULT 'idle',
  qr TEXT,
  phone TEXT,
  groups TEXT NOT NULL DEFAULT '[]',
  session TEXT,
  line_start TEXT,
  paused_until INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);
INSERT OR IGNORE INTO wa_state(id) VALUES (1);

CREATE TABLE IF NOT EXISTS wa_group (
  id INTEGER PRIMARY KEY CHECK (id=1),
  jid TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS wa_member (
  phone TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'member' CHECK (level IN ('member','admin')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS wa_inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wa_id TEXT NOT NULL UNIQUE,
  group_jid TEXT NOT NULL,
  phone TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_jid TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed')),
  tries INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wa_outbox_status ON wa_outbox(status, id);
