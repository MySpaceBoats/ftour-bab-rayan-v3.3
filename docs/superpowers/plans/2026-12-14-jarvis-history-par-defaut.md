# Jarvis — historique activé par défaut (opt-out) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans.

**Décision du propriétaire (2026-12-14) :** l'historique est enregistré **par défaut pour toutes les conversations, groupes ET privés** (30 jours glissants, texte seul). Elle sort du mode opt-in du design `2026-12-14-jarvis-history-design.md` (anti-objectif « message d'une conversation non activée stocké » levé). `#mrjar|hey jarvis historique off` devient l'opt-out par conversation (arrête et efface) ; `on` lève l'opt-out ; `statut` répond « enregistré » ou « désactivé ». Les tiers ne sont toujours pas prévenus (activation silencieuse déjà acceptée). Reste owner-only pour on/off/statut.

**Architecture (appel du contrôleur) :** `wa_chat_history` devient la table des **opt-out** : une ligne `enabled=0` = conversation désactivée ; absence de ligne = enregistrée. Le Worker reste l'autorité : `recordHistory` insère sauf si une ligne `enabled=0` existe pour le chat (un seul `INSERT … SELECT … WHERE NOT EXISTS (opt-out)` atomique). Le conteneur n'a plus besoin d'une liste blanche : il poste tout texte de notify (hors envois de Jarvis) ; la liste `GET /history-chats` devient `{ disabled: string[] }` (pré-filtre d'économie de requêtes, échec = on poste quand même, le Worker tranche).

**Spec / Contexte :** worker/wa-history.ts, worker/wa-agent.ts (`/history`, `/history-chats`, commande), worker/jarvis-tools.ts (history_*), worker/wa-admin.ts + AdminWhatsapp.tsx (carte), wa-agent/context.mjs (`historyEntry`) + server.mjs, worker/jarvis-db.ts (tables protégées inchangées).

## Review Focus
- `off` puis nouveau message : rien n'est stocké ; `on` après `off` repart de zéro ; `off` sur un chat jamais vu crée l'opt-out (messages futurs non stockés) et répond honnêtement.
- Chat privé `@lid` vs numéro (deux jid) : opt-out sous un jid ne couvre pas l'autre — documenter, ne pas promettre plus que fait.
- Lecture bornée 30 jours conservée ; purge cron inchangée ; `historySummary` = chats ayant des messages (plus de « enabled_at »).
- Commande jamais stockée (déjà le cas) ; messages de Jarvis jamais stockés ; messages `append`/non-texte ignorés.
- Volume : compter les requêtes `/history` par message (D1 écritures) ; pas de file, perte acceptée.
- Migration : `wa-history.sql` inchangée (colonne `enabled` existe) ; pas de backfill ; `enabled_at` devient la date d'opt-out/opt-in.
- Les outils history_* ne disent plus « non activé ici » sauf opt-out explicite (« Historique désactivé ici »).

### Task 1: Worker — sémantique opt-out
Files: worker/wa-history.ts, worker/wa-agent.ts, worker/jarvis-tools.ts, worker/wa-history.test.ts, worker/wa-agent.test.ts, worker/jarvis-tools.test.ts.
- `recordHistory`: `WHERE NOT EXISTS (SELECT 1 FROM wa_chat_history WHERE chat_jid=? AND enabled=0)`.
- `disableChat(db, chat, now)`: upsert `enabled=0, enabled_at=now`, supprime `wa_history` du chat ; retourne toujours true (opt-out posé). `enableChat(db, chat, by, now)`: supprime la ligne d'opt-out ; retourne si une ligne existait. `chatStatus` : `{ enabled: boolean (pas d'opt-out), count, since }`. `disabledChats(db): string[]` remplace `enabledChats`. `historySummary` : une ligne par chat ayant des messages (`count`, `oldest`) + indicateur `disabled` pour les opt-out.
- Routes: `GET /history-chats` → `{ disabled }`; `POST /history` inchangé côté contrat.
- Commande: réponses « Historique : enregistré (N messages…) » / « Historique désactivé et effacé pour cette conversation. » / « Historique réactivé. ».
- Outils history_*: refus seulement si opt-out.
- Tests: opt-out/opt-in, chat jamais vu enregistré par défaut, `off` efface et bloque, `on` repart de zéro, DM `@lid`, outils, admin sans texte.

### Task 2: Conteneur + admin
Files: wa-agent/context.mjs, wa-agent/server.mjs, wa-agent/context.test.mjs, client/src/features/ops/admin/AdminWhatsapp.tsx, worker/wa-admin.ts (+test).
- `historyEntry`: plus de filtre `historyChats.has(chat)` ; reste un pré-filtre `disabledChats` (Set) ; conserver exclusions (notify seulement, texte, envois de Jarvis, chat sans pair résolvable). `refreshHistoryChats` : en échec, vider le pré-filtre après 60 s (on poste, le Worker tranche).
- Carte admin : « Historique » liste chats avec messages + chats désactivés ; jamais de texte.

### Task 3: Vérification + mise en service
`pnpm test` (27 échecs préexistants, aucun nouveau), `pnpm check` (21), `cd wa-agent && npm test`. Mise en service : `pnpm build:cloudflare && npx wrangler deploy` (Docker local requis pour l'image) — à faire avec l'accord explicite du propriétaire. Aucune migration nouvelle.
