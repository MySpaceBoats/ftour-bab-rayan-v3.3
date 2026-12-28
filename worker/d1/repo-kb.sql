-- Mémoire des dépôts GitHub de Jarvis (index plein texte FTS5 + fiche par dépôt). Idempotent ; le code crée aussi ces tables au besoin.
CREATE TABLE IF NOT EXISTS kb_repo (repo TEXT PRIMARY KEY, branch TEXT, pushed_at TEXT, status TEXT NOT NULL DEFAULT 'new', indexed_at INTEGER NOT NULL DEFAULT 0, files INTEGER NOT NULL DEFAULT 0, readme TEXT, tops TEXT);
CREATE TABLE IF NOT EXISTS kb_file (repo TEXT NOT NULL, path TEXT NOT NULL, sha TEXT NOT NULL, PRIMARY KEY (repo, path));
CREATE TABLE IF NOT EXISTS kb_meta (k TEXT PRIMARY KEY, v TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(repo UNINDEXED, path UNINDEXED, body, tokenize = 'trigram');
