-- Groupes WhatsApp activés en plus du groupe principal (Jarvis y répond aux membres). Idempotent ; le code crée aussi la table au besoin.
CREATE TABLE IF NOT EXISTS wa_group_extra (jid TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '');
