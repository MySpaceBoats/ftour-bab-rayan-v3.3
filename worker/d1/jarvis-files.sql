-- Espace de stockage de Jarvis : fichiers dans R2 (JARVIS_FILES), métadonnées ici. Idempotent ; le code crée aussi la table au besoin.
CREATE TABLE IF NOT EXISTS jv_file (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, owner TEXT, chat TEXT, source TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL);
