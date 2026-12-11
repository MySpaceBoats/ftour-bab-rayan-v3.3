# Jarvis phase 1 — module WhatsApp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un agent WhatsApp (Baileys) relié au Worker lit et écrit dans un groupe d'équipe ; `#mrjarvis` d'un membre autorisé reçoit la réponse « Présent. » ; page admin pour QR, statut, groupe, autorisés, pause.

**Architecture:** Le Worker (D1) est la source de vérité : tables `wa_*`, file d'envoi, routes `/api/wa-agent/*` (agent, secret partagé) et `/api/wa-admin` (admin). L'agent (`wa-agent/`, Node) tourne dans un **Cloudflare Container** (classe `WaAgent`, Durable Object) gardé éveillé par le cron ; il tire les messages à envoyer et remonte les reçus, comme `comboard/social/wa/server.mjs`. Toute la logique testable vit dans `worker/` ; l'agent reste mince.

**Tech Stack:** TypeScript, Cloudflare Worker + D1 + Containers (`@cloudflare/containers`), Vitest + `node:sqlite` (D1 simulé), React 19 + wouter (admin), Baileys (`@whiskeysockets/baileys`) dans `wa-agent/` seulement.

**Spec:** `docs/superpowers/specs/2026-12-11-jarvis-whatsapp-design.md` (section 1 « Module WhatsApp », section 4 « Vie privée »). Réponses, plan et textes en français.

## Global Constraints

- `pnpm test` hermétique (aucun réseau, aucun WhatsApp réel) ; aucun test ignoré ; `pnpm check` propre.
- Pas de montée de version majeure ; Baileys n'est installé que dans `wa-agent/package.json`, pas dans le `package.json` racine.
- Déclencheur : `#mrjarvis`, insensible à la casse. DM et autres groupes ignorés. Un seul groupe activé en v1.
- Numéro absent de `wa_member` : refus poli, aucune action.
- Plafond d'envoi : démarre à 15/jour, +3 par jour d'ancienneté de la ligne, max 60 (`WA_DAILY_MAX`). Pause de 6 h après un 403 WhatsApp.
- Messages enregistrés : uniquement ceux contenant `#mrjarvis`. Purge de `wa_inbox` à 90 jours.
- Routes agent : secret `WA_AGENT_SECRET` (en-tête `Authorization: Bearer`). Session WhatsApp chiffrée AES-GCM avec `WA_SESSION_KEY` (base64, 32 octets).
- Routes admin : rôles `admin` et `super_admin`, jamais le mode démo.
- Hébergement : Cloudflare Container `WaAgent` (`max_instances = 1`, une seule connexion WhatsApp). Disque éphémère : la session est restaurée depuis D1 à chaque démarrage. Le conteneur s'endort sans activité : cron `*/5 * * * *` qui le réveille, `sleepAfter = "10m"`. Le travail quotidien existant (`ensureRollingOpenDays`, rappels bénévoles) ne doit s'exécuter que pour le cron `5 23 * * *`.
- Variables Worker : `WA_AGENT_API` (URL publique du Worker, `[vars]` de `wrangler.toml`), secrets `WA_AGENT_SECRET`, `WA_SESSION_KEY`. Le Worker les passe au conteneur en `envVars`.
- Style existant : D1 via `D1Like` de `./gallery-d1`, SQL idempotent dans `worker/d1/`, tests colocalisés `worker/*.test.ts`.

## Review Focus

- `#MrJarvis`, `  #mrjarvis ok` et `#mrjarvis` seul déclenchent ; `#mrjarvis2` et `x#mrjarvis` ne déclenchent pas (Task 1).
- Numéros saisis `+212 6 12-34 56 78` et reçus `212612345678@s.whatsapp.net` ou `…:12@s.whatsapp.net` désignent le même membre ; un expéditeur `@lid` sans numéro est refusé sans erreur (Task 1, Task 2).
- `WA_AGENT_SECRET` absent ou mauvais : 503 / 401, jamais d'accès ouvert (Task 2).
- Le cron `*/5` ne relance pas `ensureRollingOpenDays` ni les rappels bénévoles ; le cron `5 23 * * *` les lance toujours (Task 4).
- Le même message livré deux fois par l'agent ne crée ni deuxième ligne ni deuxième réponse (Task 2).
- Plafond atteint ou ligne en pause : les messages restent en file, rien n'est perdu ni envoyé ; un message « en envoi » abandonné est repris une seule fois après 5 min (Task 2).

---

## File Structure

- Create `worker/d1/wa.sql` : schéma `wa_state`, `wa_group`, `wa_member`, `wa_inbox`, `wa_outbox`.
- Create `worker/wa-core.ts` : fonctions pures (déclencheur, numéros, plafond, frappe, chiffrement de session).
- Create `worker/wa-store.ts` : accès D1 (état, groupe, membres, inbox, outbox).
- Create `worker/wa-test-utils.ts` : `fakeWaDb()` D1 simulé avec `wa.sql` appliqué (partagé par les 3 tests).
- Create `worker/wa-agent.ts` : routes `/api/wa-agent/*` + traitement d'un message reçu.
- Create `worker/wa-admin.ts` : routes `/api/wa-admin`.
- Modify `worker/index.ts` : `Env`, branchement des deux handlers, purge dans `scheduled`.
- Create `wa-agent/` (`package.json`, `server.mjs`, `Dockerfile`) : l'agent Baileys, image du conteneur.
- Create `worker/wa-container.ts` : classe `WaAgent` + `keepWaAgentAlive(env)`.
- Modify `wrangler.toml` : conteneur, binding, migration, cron, variable.
- Create `client/src/features/ops/admin/AdminWhatsapp.tsx`; modify `AdminRoutes.tsx`, `_shell/adminRouteMap.ts`, `client/src/shared/rbac/permissions.ts`.

---

### Task 1: Schéma et fonctions pures

**Files:**
- Create: `worker/d1/wa.sql`, `worker/wa-core.ts`
- Test: `worker/wa-core.test.ts`

**Interfaces:**
- Produces (`wa-core.ts`):
  - `hasTag(text: string): boolean` — vrai si `/(^|\s)#mrjarvis(?!\w)/i`.
  - `stripTag(text: string): string` — retire le tag, trim.
  - `normalizePhone(input: string): string` — chiffres seulement, retire le suffixe `:device` et `@…` d'un jid ; `""` si moins de 8 chiffres.
  - `phoneFromJid(jid: string): string` — `""` pour `@lid`, `@g.us` ou tout jid qui n'est pas `@s.whatsapp.net`.
  - `dailyCap(lineDays: number, max = 60): number` — `min(max, 15 + 3 * lineDays)`.
  - `typingMs(text: string): number` — `min(6000, 800 + 40 * text.length)`.
  - `sealSession(keyB64: string, plain: string): Promise<string>` et `openSession(keyB64: string, sealed: string): Promise<string>` — AES-GCM WebCrypto, IV aléatoire de 12 octets préfixé, base64 ; `openSession` lève une erreur si la clé ou les données sont fausses.

- [ ] **Step 1: Write the failing tests** (`worker/wa-core.test.ts`)
  - `hasTag`: vrai pour `"#MrJarvis"`, `"  #mrjarvis ok"`, `"salut\n#mrjarvis note: x"` ; faux pour `"#mrjarvis2"`, `"x#mrjarvis"`, `"mrjarvis"`.
  - `normalizePhone("+212 6 12-34 56 78") === "212612345678"` ; `normalizePhone("212612345678:12@s.whatsapp.net") === "212612345678"` ; `normalizePhone("123") === ""`.
  - `phoneFromJid("212612345678:12@s.whatsapp.net") === "212612345678"` ; `phoneFromJid("99999@lid") === ""` ; `phoneFromJid("123@g.us") === ""`.
  - `dailyCap(0) === 15`, `dailyCap(5) === 30`, `dailyCap(100) === 60`, `dailyCap(100, 40) === 40`.
  - `typingMs("")` = 800 ; texte de 1000 caractères = 6000.
  - `openSession(k, await sealSession(k, "abc")) === "abc"` ; deux `sealSession` du même texte donnent des chaînes différentes ; `openSession(autreClé, sealed)` rejette. Clé de test : 32 octets en base64.
- [ ] **Step 2: Run to verify fail** — `pnpm vitest run worker/wa-core.test.ts` → FAIL (module absent).
- [ ] **Step 3: Implement** `worker/wa-core.ts` avec les signatures ci-dessus, et `worker/d1/wa.sql` (idempotent, `CREATE TABLE IF NOT EXISTS`, commentaire d'application `wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/wa.sql` comme `hub.sql`) :
  - `wa_state(id INTEGER PRIMARY KEY CHECK (id=1), status TEXT NOT NULL DEFAULT 'idle', qr TEXT, phone TEXT, groups TEXT NOT NULL DEFAULT '[]', session TEXT, line_start TEXT, paused_until INTEGER NOT NULL DEFAULT 0, updated_at TEXT)` + `INSERT OR IGNORE INTO wa_state(id) VALUES (1)`.
  - `wa_group(id INTEGER PRIMARY KEY CHECK (id=1), jid TEXT NOT NULL, name TEXT NOT NULL DEFAULT '')`.
  - `wa_member(phone TEXT PRIMARY KEY, name TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'member' CHECK (level IN ('member','admin')), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`.
  - `wa_inbox(id INTEGER PRIMARY KEY AUTOINCREMENT, wa_id TEXT NOT NULL UNIQUE, group_jid TEXT NOT NULL, phone TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL)` (ms epoch).
  - `wa_outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, group_jid TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed')), tries INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, claimed_at INTEGER, sent_at INTEGER)` + index sur `(status, id)`.
- [ ] **Step 4: Run to verify pass** — `pnpm vitest run worker/wa-core.test.ts` → PASS.
- [ ] **Step 5: Commit** — `git add worker/d1/wa.sql worker/wa-core.ts worker/wa-core.test.ts docs/superpowers && git commit -m "feat(wa): schema D1 et fonctions pures du module WhatsApp"` (message terminé par la ligne Co-Authored-By du harnais).

---

### Task 2: Accès D1, file d'envoi et routes de l'agent

**Files:**
- Create: `worker/wa-test-utils.ts`, `worker/wa-store.ts`, `worker/wa-agent.ts`
- Test: `worker/wa-store.test.ts`, `worker/wa-agent.test.ts`

**Interfaces:**
- Consumes (Task 1): `hasTag`, `normalizePhone`, `phoneFromJid`, `dailyCap`, `typingMs`, `sealSession`, `openSession`; schéma `wa.sql`.
- Produces (`wa-test-utils.ts`): `fakeWaDb(): D1Like` — base `node:sqlite` en mémoire avec `wa.sql` appliqué deux fois (idempotence), même adaptateur que `donations-d1.test.ts`.
- Produces (`wa-store.ts`, tous prennent `db: D1Like` en premier) :
  - `type WaState = { status: string; qr: string | null; phone: string | null; groups: {jid: string; name: string}[]; paused_until: number; line_start: string | null }`
  - `getState(db): Promise<WaState>` ; `saveState(db, p: { status: string; qr?: string | null; phone?: string | null; groups?: {jid: string; name: string}[] }): Promise<void>` (fixe `line_start` seulement via `markSent`).
  - `getSession(db): Promise<string | null>` ; `putSession(db, sealed: string): Promise<void>`.
  - `getGroup(db): Promise<{jid: string; name: string} | null>` ; `setGroup(db, jid: string, name: string): Promise<void>`.
  - `listMembers(db): Promise<{phone: string; name: string; level: "member" | "admin"}[]>` ; `addMember(db, m: {phone: string; name: string; level: "member" | "admin"}): Promise<void>` (téléphone normalisé, rejette `""`) ; `removeMember(db, phone: string): Promise<void>` ; `memberByPhone(db, phone: string)` → membre ou `null`.
  - `recordInbox(db, m: {waId: string; groupJid: string; phone: string; text: string}, now: number): Promise<number | null>` — `null` si `wa_id` déjà vu.
  - `enqueue(db, groupJid: string, text: string, now: number): Promise<number>`.
  - `claimOutbox(db, now: number, limit?: number): Promise<{id: number; group_jid: string; text: string}[]>` — vide si `now < paused_until` ou si `sentLast24h >= dailyCap(lineDays)` ; sinon passe les plus anciens `queued` (et les `sending` avec `claimed_at < now - 5 min`, une reprise max via `tries`) en `sending`, sans dépasser la capacité restante.
  - `markSent(db, id: number, ok: boolean, now: number, error?: string): Promise<void>` — `ok` : `sent`, fixe `line_start` (date du jour) s'il est vide ; sinon `failed` si `tries >= 3`, `queued` sinon.
  - `pauseFor(db, hours: number, now: number): Promise<void>` ; `sentLast24h(db, now: number): Promise<number>` ; `purgeInbox(db, now: number, days = 90): Promise<void>`.
- Produces (`wa-agent.ts`) :
  - `handleInbound(db, m: {id: string; group: string; from: string; text: string}, now: number): Promise<"ignored" | "duplicate" | "refused" | "replied">` — ignore si groupe ≠ groupe activé ou sans tag ; `recordInbox` ; expéditeur absent de `wa_member` (ou `phoneFromJid` vide) → refus mis en file « Désolé, ce numéro n'est pas autorisé à me donner des ordres. » au plus un par 10 min pour le groupe ; sinon met en file « Présent. ».
  - `handleWaAgentRequest(request: Request, env: Env, cors: Record<string, string>): Promise<Response | null>` — `null` hors `/api/wa-agent/`. Routes (toutes JSON) : `POST /state` `{status, qr?, phone?, groups?}` ; `GET /session` → `{session: string | null}` (clair, ouvert par la clé) ; `PUT /session` `{session}` (scellé avant stockage) ; `POST /inbox` `{id, group, from, text}` → `{result}` ; `POST /claim` → `{messages: {id, group, text, typingMs}[]}` ; `POST /sent` `{id, ok, error?, forbidden?}` (`forbidden` → `pauseFor(6)`). Auth : `WA_AGENT_SECRET` absent → 503 ; en-tête faux ou absent → 401 (comparaison à temps constant) ; `WA_SESSION_KEY` absent → 503 sur les routes session.

- [ ] **Step 1: Write failing store tests** (`worker/wa-store.test.ts`) :
  - `recordInbox` deux fois avec le même `waId` → `null` la 2ᵉ fois, une seule ligne.
  - `addMember` avec `"+212 6 12-34 56 78"` puis `memberByPhone(db, "212612345678")` trouve ; `addMember(db, {phone: "12", …})` rejette.
  - `claimOutbox` : 3 messages en file, ligne neuve (cap 15) → renvoie les 3 en ordre d'`id` ; un second appel immédiat renvoie `[]` (déjà `sending`) ; après 6 min le message toujours `sending` est repris, puis abandonné (`failed`) quand `tries` atteint 3 via `markSent(ok=false)`.
  - Plafond : 15 messages `sent` dans les dernières 24 h sur une ligne neuve → `claimOutbox` vide, les messages restent `queued` ; `pauseFor(db, 1, now)` → vide aussi, et à `now + 61 min` ils partent.
  - `purgeInbox` supprime à 91 jours, garde à 89.
- [ ] **Step 2: Write failing agent tests** (`worker/wa-agent.test.ts`, `fetch` inutile) :
  - `handleInbound` : tag + membre autorisé → `"replied"`, file contient « Présent. » ; deuxième livraison même `id` → `"duplicate"`, file inchangée ; autre groupe → `"ignored"` ; sans tag → `"ignored"` et rien dans `wa_inbox` ; inconnu → `"refused"` ; `from: "99999@lid"` → `"refused"` sans exception ; deux inconnus à la suite → un seul message de refus en file.
  - `handleWaAgentRequest` : chemin étranger → `null` ; sans `WA_AGENT_SECRET` → 503 ; mauvais secret → 401 ; `POST /inbox` valide → 200 `{result: "replied"}` ; `PUT /session` puis `GET /session` renvoient la même chaîne et la valeur stockée en D1 n'est pas égale à la chaîne en clair ; `POST /sent` avec `forbidden: true` → `getState().paused_until > now`.
- [ ] **Step 3: Run to verify fail** — `pnpm vitest run worker/wa-store.test.ts worker/wa-agent.test.ts` → FAIL.
- [ ] **Step 4: Implement** `wa-test-utils.ts`, `wa-store.ts`, `wa-agent.ts` selon les signatures. `claimOutbox` en une transaction logique : `UPDATE … SET status='sending', claimed_at=?, tries=tries+1 WHERE id IN (…)` puis relecture.
- [ ] **Step 5: Run to verify pass** — mêmes commandes → PASS.
- [ ] **Step 6: Commit** — `git add worker/wa-*.ts worker/wa-*.test.ts && git commit -m "feat(wa): file d'envoi D1 et routes de l'agent WhatsApp"`.

---

### Task 3: Routes admin et branchement du Worker

**Files:**
- Create: `worker/wa-admin.ts`
- Modify: `worker/index.ts` (`Env` ligne 17+, branchement après `handleSuperAssistantRequest` ligne ~189, `scheduled` ligne ~137)
- Test: `worker/wa-admin.test.ts`

**Interfaces:**
- Consumes (Task 2): `getState`, `getGroup`, `setGroup`, `listMembers`, `addMember`, `removeMember`, `pauseFor`, `enqueue`, `sentLast24h`, `purgeInbox`, `fakeWaDb`.
- Produces: `handleWaAdminRequest(request: Request, env: Env, cors: Record<string, string>, auth?: (r: Request, e: Env) => Promise<{role: string; isDemo?: boolean} | null>): Promise<Response | null>` — `null` hors `/api/wa-admin`. Le 4ᵉ paramètre (par défaut : `createWorkerContext(...).user`) permet de tester sans Supabase.
  - `GET` → `{state: {status, qr, phone, groups, pausedUntil}, group, members, sentToday}`.
  - `POST` `{action: "group", jid, name}` (le `jid` doit être dans `state.groups`, sinon 400) ; `{action: "member:add", phone, name, level}` (numéro invalide → 400) ; `{action: "member:remove", phone}` ; `{action: "pause", hours}` (`hours` 0 = reprendre ; 1–72 sinon 400) ; `{action: "test"}` (met « Jarvis est connecté. » en file dans le groupe activé, 400 si aucun groupe).
  - Accès : `admin` ou `super_admin`, non démo ; sinon 403. Aucun secret ni `session` dans les réponses.
- Modifie `Env` : `WA_AGENT_SECRET?: string; WA_SESSION_KEY?: string; WA_DAILY_MAX?: string;`. `index.ts` appelle `handleWaAgentRequest` puis `handleWaAdminRequest` ; `scheduled` appelle `purgeInbox(env.DB, Date.now())` dans son `try` existant.

- [ ] **Step 1: Write failing tests** (`worker/wa-admin.test.ts`) : chemin étranger → `null` ; utilisateur `user` → 403, démo → 403, absent → 403 ; `member:add` puis `GET` liste le membre ; `group` avec un `jid` hors `state.groups` → 400, avec un jid annoncé via `saveState` → 200 ; `pause` 100 → 400 ; `test` sans groupe → 400, avec groupe → file contient « Jarvis est connecté. » ; le JSON de `GET` ne contient pas la chaîne `session`.
- [ ] **Step 2: Run to verify fail** — `pnpm vitest run worker/wa-admin.test.ts` → FAIL.
- [ ] **Step 3: Implement** `wa-admin.ts` et le branchement dans `index.ts` (imports, `Env`, deux appels, purge).
- [ ] **Step 4: Run to verify pass** — `pnpm vitest run worker/wa-admin.test.ts && pnpm check && pnpm test` → tout PASS, aucun test existant cassé.
- [ ] **Step 5: Commit** — `git add worker/wa-admin.ts worker/wa-admin.test.ts worker/index.ts && git commit -m "feat(wa): routes admin WhatsApp et branchement du Worker"`.

---

### Task 4: Agent WhatsApp en Cloudflare Container

**Files:**
- Create: `wa-agent/package.json`, `wa-agent/server.mjs`, `wa-agent/Dockerfile`, `worker/wa-container.ts`
- Modify: `wrangler.toml`, `worker/index.ts` (export de `WaAgent`, `Env`, `scheduled`), `package.json` (dépendance `@cloudflare/containers`, même version que celle tirée par `@cloudflare/sandbox` 0.7)
- Test: `worker/wa-container.test.ts`

**Interfaces:**
- Consumes (Task 2): routes `/api/wa-agent/{state,session,inbox,claim,sent}`.
- Produces (`wa-container.ts`) :
  - `class WaAgent extends Container` : `defaultPort = 8080`, `sleepAfter = "10m"`, `envVars = { API: env.WA_AGENT_API, SECRET: env.WA_AGENT_SECRET }` (vides si absents).
  - `keepWaAgentAlive(env: Env, getStub?: (env: Env) => { fetch(r: Request): Promise<Response> }): Promise<"started" | "skipped">` — `"skipped"` sans lancer le conteneur si `WA_AGENT`, `WA_AGENT_API`, `WA_AGENT_SECRET` ou `WA_SESSION_KEY` manque ou si `wa_state.status` vaut `"logged_out"` ; sinon envoie `GET /health` au stub (instance `"main"`), ce qui démarre ou réveille le conteneur. `getStub` est injectable pour les tests.
- Modifie `Env` : `WA_AGENT?: DurableObjectNamespace; WA_AGENT_API?: string`. Modifie `scheduled(event)` : `if (event.cron === "5 23 * * *")` autour du travail existant ; sinon `keepWaAgentAlive(env)` (le cron quotidien l'appelle aussi). `wrangler.toml` : `[[containers]] class_name = "WaAgent"`, `image = "./wa-agent/Dockerfile"`, `max_instances = 1`, `instance_type = "basic"` ; `[[durable_objects.bindings]] name = "WA_AGENT"` ; migration `tag = "v3"`, `new_sqlite_classes = ["WaAgent"]` ; `crons = ["5 23 * * *", "*/5 * * * *"]` ; `[vars] WA_AGENT_API = "<URL publique du Worker de production>"`. Le bloc `[env.staging]` n'obtient ni conteneur ni cron (agent de production seulement).
- L'agent (`server.mjs`) : écoute `GET /health` → `ok` sur le port 8080 ; (1) restaure la session via `GET /session` (sinon QR), (2) pousse `{status, qr, phone, groups}` vers `/state` à chaque changement et à la connexion (groupes via `sock.groupFetchAllParticipating()`), `status = "logged_out"` si WhatsApp déconnecte le compte, (3) sur chaque message de groupe texte entrant envoie `{id, group, from, text}` à `/inbox` (`from` = jid du participant), (4) toutes les 5 s appelle `/claim`, attend `typingMs`, envoie avec `sock.sendMessage(group, {text})`, rapporte `/sent` (`forbidden: true` sur une erreur 403), (5) sauvegarde la session par `PUT /session` quand les clés changent, (6) ne fait aucune écriture disque dont il dépende après redémarrage.

- [ ] **Step 1: Write failing tests** (`worker/wa-container.test.ts`) : sans `WA_AGENT_SECRET` → `"skipped"` et `getStub` jamais appelé ; sans `WA_SESSION_KEY` ou `WA_AGENT` → `"skipped"` ; `wa_state.status = "logged_out"` → `"skipped"` ; config complète → `"started"` et le stub a reçu un `GET` sur `/health`. `scheduled` n'est pas testé directement (importe `cloudflare:workers`) : la condition `event.cron` est vérifiée par relecture et par `pnpm check`.
- [ ] **Step 2: Run to verify fail** — `pnpm vitest run worker/wa-container.test.ts` → FAIL.
- [ ] **Step 3: Implement** `keepWaAgentAlive` dans `wa-container.ts` en gardant `import { Container } from "@cloudflare/containers"` hors du chemin testé (classe `WaAgent` dans un fichier séparé `worker/wa-container-class.ts` exporté depuis `index.ts`, comme `Sandbox`), pour que le test n'importe pas `cloudflare:workers`. Mettre à jour `index.ts`, `wrangler.toml`, `package.json`.
- [ ] **Step 4: Port de l'agent** : lecture `/Users/redasebbani/Documents/Projects/brighterminds-maroc/comboard/social/wa/server.mjs` (274 lignes) ; retirer campagnes, vérification de numéros, opt-out, lignes multiples, `/start` et `/logout` HTTP ; garder connexion Baileys, QR, sauvegarde/restauration de session, reconnexion. `package.json` : `"type": "module"`, dépendances `@whiskeysockets/baileys`, `pino`, `qrcode` aux versions du comboard. `Dockerfile` : `node:22-slim`, `EXPOSE 8080`, `CMD ["node", "server.mjs"]`. `// ponytail: un seul numéro, un seul groupe ; test manuel uniquement (connexion WhatsApp réelle).`
- [ ] **Step 5: Verify** — `pnpm vitest run worker/wa-container.test.ts && pnpm check && pnpm test` → PASS ; `cd wa-agent && node --check server.mjs` sans erreur ; le dossier `wa-agent/` est hors du `tsconfig` racine (l'exclure sinon).
- [ ] **Step 6: Commit** — `git add wa-agent worker/wa-container*.ts worker/wa-container.test.ts worker/index.ts wrangler.toml package.json pnpm-lock.yaml && git commit -m "feat(wa): agent WhatsApp en Cloudflare Container"`.

---

### Task 5: Page admin WhatsApp et mise en service

**Files:**
- Create: `client/src/features/ops/admin/AdminWhatsapp.tsx`
- Modify: `client/src/features/ops/admin/AdminRoutes.tsx` (routes `/admin/whatsapp` et `/admin3/whatsapp`, comme `utilisateurs` lignes ~195), `client/src/features/ops/admin/_shell/adminRouteMap.ts` (entrée `{ id: 'whatsapp', label: 'WhatsApp Jarvis', route: '/admin/whatsapp' }` dans « Système », plus les deux maps de la fin du fichier), `client/src/shared/rbac/permissions.ts` (route `/admin/whatsapp` → `admin`, `super_admin`)

**Interfaces:**
- Consumes (Task 3): `GET/POST /api/wa-admin` ; même base d'URL et en-tête `Authorization: Bearer ${getStoredSession()?.accessToken}` que `AdminSuperAssistant.tsx` (lignes 5–7 et 58–60).
- Produces: composant par défaut `AdminWhatsapp()` dans `<RequireRole route="/admin/whatsapp">` : carte statut (QR en `<img>` quand `status === "qr"`, numéro quand connecté, rafraîchi toutes les 3 s tant que la page est ouverte), sélecteur de groupe parmi `state.groups`, tableau des autorisés (ajout nom + numéro international + niveau, suppression), boutons « Pause 6 h » / « Reprendre » et « Envoyer un test », compteur « envoyés sur 24 h ». Textes en français, `sonner` pour les erreurs, composants `Card`/`Button`/`Input` existants.

- [ ] **Step 1: Implement** la page, la route, l'entrée de menu et la règle RBAC.
- [ ] **Step 2: Verify** — `pnpm check && pnpm test` → PASS.
- [ ] **Step 3: Commit** — `git add client && git commit -m "feat(admin): page WhatsApp Jarvis (statut, groupe, autorisés)"`.
- [ ] **Step 4: Mise en service (avec l'utilisateur, aucune commande distante sans son accord)** : (a) `wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/wa.sql` ; (b) secrets `WA_AGENT_SECRET` (aléatoire, 32 octets) et `WA_SESSION_KEY` (`openssl rand -base64 32`) via `wrangler secret put` ; (c) ajouter `WA_AGENT_API` dans `wrangler.toml` puis déployer le Worker ; (d) construire l'image du conteneur : `wrangler deploy` la construit avec Docker en local (Docker doit être installé sur la machine qui déploie) puis la pousse chez Cloudflare ; sans Docker local, utiliser un déploiement depuis une CI qui en a un ; le conteneur démarre au premier cron `*/5` (≤ 5 min) ; (e) scanner le QR depuis `/admin/whatsapp` avec le numéro dédié ; (f) ajouter le numéro dans le groupe, le choisir dans la page, ajouter un membre autorisé, cliquer « Envoyer un test », puis écrire `#mrjarvis` depuis ce membre → réponse « Présent. » dans le groupe. Critère de réussite phase 1.

---

## Self-review

- **Couverture du spec (section 1, 4, phase 1)** : agent + tirage (T4/T2), session chiffrée (T1/T2), sécurité d'envoi plafond/frappe/pause (T1/T2), tables `wa_state/wa_group/wa_member/wa_inbox/wa_outbox` (T1), déclencheur et rôles (T1/T2), page admin QR/statut/groupe/autorisés/pause (T3/T5), purge 90 jours (T3), « Jarvis répond présent » (T2). Hors phase 1 : tables `pm_*`, `jarvis_actions`, modèle IA, 10 messages de contexte (phase 3). Message d'épinglage de confidentialité : à ajouter en phase 3 avec la capture du contexte.
- **Hébergement (message de l'utilisateur)** : Task 4 couvre le conteneur, le réveil par cron et le non-régression du cron quotidien ; l'hôte Docker du spec (« mes appels ») est remplacé par Cloudflare Container, le spec est mis à jour en conséquence.
- **Types** : `WaState`, `claimOutbox`, `markSent`, `handleInbound`, `handleWaAdminRequest` utilisés avec les mêmes noms et signatures dans T2, T3 et T4.
- **Proportion** : le plan est plus long que le spec mais ne contient pas de corps de fonction ; chaque test est nommé avec ses valeurs.
