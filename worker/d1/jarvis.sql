-- Actions proposees par Jarvis, executees apres confirmation (phase 4). Idempotent. Appliquer : wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/jarvis.sql
CREATE TABLE IF NOT EXISTS jarvis_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  summary TEXT NOT NULL,
  author_phone TEXT NOT NULL,
  author_level TEXT NOT NULL CHECK (author_level IN ('member','admin')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','cancelled','expired','failed')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  executed_at INTEGER,
  result TEXT
);
CREATE INDEX IF NOT EXISTS idx_jarvis_actions_pending ON jarvis_actions(status, expires_at);
