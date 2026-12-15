# Jarvis — notes vocales WhatsApp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal:** Jarvis transcrit les notes vocales WhatsApp (Workers AI Whisper), les enregistre dans l'historique (préfixe « 🎤 »), et y répond sans balise `#mrjar` quand la transcription contient le déclencheur parlé.

**Décisions du propriétaire (2026-12-15) :** Jarvis peut répondre à un audio sans balise `#mrjar`.
**Ruling (contrôleur) :** la ligne WhatsApp est le numéro du propriétaire (ses propres vocaux `fromMe`, et tous ses contacts). Répondre à *tout* vocal d'un membre noierait les conversations. Règle unique : un vocal déclenche Jarvis seulement si la transcription contient le déclencheur parlé `/\b(?:hey\s+jarvis|mr\.?\s*jarvis|mister\s+jarvis|mr\.?\s*jar|jarvis)\b/i`, émis par un membre autorisé (ou le propriétaire `fromMe`). Sinon : transcrit et enregistré seulement. Coût si faux : le propriétaire dit « réponds à tous les vocaux » → retirer la condition.

**Architecture:** Le conteneur télécharge l'audio (Baileys `downloadMediaMessage`) et l'envoie en JSON/base64 à `POST /api/wa-agent/audio`. Le Worker transcrit via le binding `AI` (`@cf/openai/whisper-large-v3-turbo`, entrée `{ audio: <base64> }`, sortie `{ text }`), enregistre l'historique, et si déclenché appelle `handleInbound` avec le texte `#mrjar <transcription>`.

## Global Constraints
- Tests hermétiques (AI simulé), aucun test ignoré, `pnpm check` sans nouvelle erreur (baseline : 27 tests en échec dans le dépôt, vérifier le décompte avant/après), `cd wa-agent && npm test` vert.
- Limites : audio ≤ 4 Mo (octets décodés) et ≤ 180 s ; au-delà : ignoré (rien d'enregistré). Échec de transcription : rien d'enregistré, réponse 200 `{result:"ignored"}` côté Worker, jamais d'exception visible de l'utilisateur.
- Opt-out `historique off` respecté (le Worker tranche via `recordHistory`). Jamais d'audio stocké : seul le texte transcrit est conservé.
- Le texte de la transcription est une donnée non fiable : mêmes garde-fous que tout message (taint/injection inchangés).
- Un non-membre en groupe configuré ne reçoit jamais le message de refus à cause d'un vocal : vocal de non-membre = historique seulement.
- Pas de déploiement, push, ni commande wrangler distante dans les tâches.

---

### Task 1: Worker — transcription et route `/audio`
Files: worker/wa-audio.ts (new), worker/wa-agent.ts, worker/index.ts (`Env.AI?: Ai`), wrangler.toml (`[ai] binding = "AI"` au niveau racine uniquement, pas staging), worker/wa-audio.test.ts (new), worker/wa-agent.test.ts.
- `wa-audio.ts` exporte : `spokenTrigger(text: string): boolean` (regex ci-dessus) ; `transcribe(ai: {run(model: string, input: unknown): Promise<unknown>}, base64: string): Promise<string | null>` (null si échec, vide ou non-string ; trim ; tronque à 2000 caractères) ; constantes `MAX_AUDIO_BYTES = 4_000_000`, `MAX_AUDIO_SECONDS = 180`.
- Route `POST /audio` dans `handleWaAgentRequest` (même auth Bearer), corps JSON `{id, chat, from, name?, ts?, fromMe?, seconds?, audio}` : valider `id/chat/audio` chaînes ; `seconds` > 180 ou audio décodé > 4 Mo → `{result:"ignored"}` avant tout appel IA ; sans `env.AI` → `{result:"ignored"}`.
- Après transcription `t` : historique via `recordHistory` avec texte `"🎤 " + t` (mêmes règles que `/history` : nom `~…` pour non-membre, ts borné). Si `spokenTrigger(t)` ET (membre autorisé OU `fromMe`) : `handleInbound(db, {id, group: chat, from, text: "#mrjar " + t, context: []}, …)` avec le même `answer`/`waitUntil`/env que `/inbox` ; `fromMe` : `from` = numéro de la ligne si absent (le conteneur envoie déjà `from` = ownJid). Réponse JSON `{result: "stored"|"ignored", triggered: boolean}`.
- Une transcription qui est une commande d'historique (`historique off`) ne doit PAS être stockée comme texte (même règle que `/history`) mais reste traitée comme commande.
- Tests : `spokenTrigger` vrai pour « hey Jarvis, quel temps », « Mister Jarvis », « jarvis » ; faux pour « le jardin », « jarvisation » (borne `\b`) ; route : vocal de membre avec « Jarvis » → déclenché, réponse en file ; vocal sans déclencheur → stocké « 🎤 … », rien en file ; non-membre avec « Jarvis » en groupe configuré → stocké, **aucun refus en file** ; trop long/lourd → ignored sans appel IA ; IA qui lève → ignored ; opt-out → non stocké ; doublon même id → pas de seconde réponse.

### Task 2: Conteneur — téléchargement et envoi
Files: wa-agent/context.mjs, wa-agent/server.mjs, wa-agent/context.test.mjs.
- `audioEntry({ type, m, ownJid, sent, disabledChats })` pur dans `context.mjs` : `null` sauf `type === 'notify'`, `m.message.audioMessage` présent (notes vocales et audios), chat ni opt-out ni sans interlocuteur résolvable (mêmes règles que `historyEntry`), pas un envoi de Jarvis (`fromMe` : `sent.hasId(id)` → null ; `ownJid` requis), `seconds` (`audioMessage.seconds`) ≤ 180 et `fileLength` ≤ 4 000 000 quand présents. Retourne `{ id, chat, from, name, ts, fromMe, seconds }` (mêmes `from/name/ts` que `historyEntry`).
- `server.mjs` : dans `messages.upsert`, si `audioEntry` non nul : `downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage })`, recheck taille ≤ 4 Mo, `call('/audio', 'POST', { ...entry, audio: buffer.toString('base64') })`, erreurs attrapées et journalisées (perte acceptée), traité séquentiellement en arrière-plan sans bloquer la boucle des messages texte (file mémoire bornée à 20 vocaux, drop + log au-delà). Ne pas toucher à la connexion (`makeWASocket`) ni au chemin texte.
- Tests node (`context.test.mjs`) : vocal notify valide ; `append` → null ; chat opt-out → null ; vocal trop long/lourd → null ; envoi de Jarvis (`sent.hasId`) → null ; message texte → null.

### Task 3: Vérification
`pnpm vitest run worker wa-agent` ; `cd wa-agent && npm test` ; `pnpm check` (aucune nouvelle erreur). Pas de déploiement : le propriétaire décide (binding AI + nouvelle image conteneur ; pour l'image, épingler explicitement le tag dans wrangler.toml si wrangler répond « no changes »).
