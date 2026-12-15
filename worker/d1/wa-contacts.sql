-- Annuaire de contacts WhatsApp (Jarvis). Idempotent. Appliquer : wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/wa-contacts.sql
CREATE TABLE IF NOT EXISTS wa_contacts (
  jid TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'contact' CHECK (kind IN ('contact','group')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_contacts_phone ON wa_contacts(phone);
CREATE INDEX IF NOT EXISTS idx_wa_contacts_name ON wa_contacts(name);
-- Demande de resynchronisation de l'annuaire (le conteneur la consomme via /claim).
CREATE TABLE IF NOT EXISTS wa_resync (id INTEGER PRIMARY KEY CHECK (id=1), requested_at INTEGER NOT NULL);
