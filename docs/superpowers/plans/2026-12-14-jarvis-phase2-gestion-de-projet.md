# Jarvis phase 2 — gestion de projet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notes, tâches, événements et rappels en D1, pages admin pour les gérer, rappels envoyés dans le groupe WhatsApp par le cron `*/5 * * * *`.

**Architecture:** Nouveau fichier SQL `worker/d1/pm.sql`, une couche `pm-store.ts` (fonctions pures sur `D1Like`), un module d'heure Casablanca, un module de rappels qui met en file `wa_outbox` (`enqueue` existant), une route admin `/api/pm-admin` calquée sur `wa-admin.ts`, trois pages React calquées sur `AdminWhatsapp.tsx`.

**Tech Stack:** TypeScript 5.9, Cloudflare Worker + D1, vitest (`node:sqlite` en mémoire via `worker/wa-test-utils.ts`), React 19, wouter, sonner.

**Spec:** `docs/superpowers/specs/2026-12-11-jarvis-whatsapp-design.md` (section 2, « Module gestion de projet »).

## Global Constraints

- Tests hermétiques : `pnpm vitest run` hors ligne, aucun test ignoré (`.skip`/`.only`).
- `pnpm check` : pas plus de 21 erreurs (baseline), aucune dans les fichiers `pm-*`, `admin-auth.ts`, `AdminPm*`.
- Fuseau explicite `Africa/Casablanca` partout (le spec interdit UTC implicite).
- Cron `*/5 * * * *` déjà dans `wrangler.toml` : ne pas ajouter de trigger.
- Routes admin : rôles `admin` et `super_admin`, jamais `isDemo`, réponse 403 sinon (comme `wa-admin.ts`).
- Jarvis écrit seulement dans le groupe configuré (`wa_group`), jamais en masse.
- Pas de montée de version majeure, pas de nouvelle dépendance.
- Ne rien pousser ni déployer sans accord explicite de l'utilisateur.

## Review Focus

- Rappel déjà échu à la création : envoyé au prochain passage du cron, une seule fois.
- Deux passages du cron simultanés sur le même rappel : un seul message en file (`UPDATE … WHERE status='pending'` conditionnel).
- Aucun groupe activé quand un rappel arrive à échéance : le rappel reste `pending`, il n'est pas perdu.
- Texte de rappel de 5 000 caractères ou vide : refusé à la création (limite 1 000, non vide).
- Date saisie invalide ou hors format : refusée, jamais stockée comme `NaN`.
- Heure d'été/Ramadan : l'offset Casablanca change (UTC+1 normal, UTC+0 pendant Ramadan) ; une saisie « 18:00 » reste 18:00 à Casablanca.

---

### Task 1: Schéma D1 et couche `pm-store`

**Files:**
- Create: `worker/d1/pm.sql`, `worker/pm-store.ts`, `worker/pm-store.test.ts`
- Modify: `worker/wa-test-utils.ts` (charger aussi `pm.sql`)

**Interfaces:**
- Consumes: `D1Like` de `./gallery-d1`.
- Produces (`pm-store.ts`) :
  - `type PmNote = { id: number; text: string; author: string; created_at: number }`
  - `type PmTask = { id: number; title: string; assignee: string; due_at: number | null; status: "open" | "done"; created_at: number }`
  - `type PmEvent = { id: number; title: string; starts_at: number; ends_at: number | null; notes: string; created_at: number }`
  - `type PmReminder = { id: number; text: string; due_at: number; status: "pending" | "sent" | "cancelled"; created_at: number; sent_at: number | null }`
  - `addNote(db, text: string, author: string, now: number): Promise<number>`; `listNotes(db, limit = 50): Promise<PmNote[]>`; `deleteNote(db, id: number): Promise<void>`
  - `addTask(db, t: { title: string; assignee?: string; due_at?: number | null }, now: number): Promise<number>`; `setTaskStatus(db, id: number, status: "open" | "done"): Promise<void>`; `listTasks(db, status?: "open" | "done"): Promise<PmTask[]>`; `deleteTask(db, id: number): Promise<void>`
  - `addEvent(db, e: { title: string; starts_at: number; ends_at?: number | null; notes?: string }, now: number): Promise<number>`; `listEvents(db, fromMs: number): Promise<PmEvent[]>` (trié par `starts_at`); `deleteEvent(db, id: number): Promise<void>`
  - `addReminder(db, r: { text: string; due_at: number }, now: number): Promise<number>`; `listReminders(db): Promise<PmReminder[]>`; `cancelReminder(db, id: number): Promise<void>` (seulement si `pending`)
  - `audit(db, actor: string, action: string, ref: string, now: number): Promise<void>` ; table `pm_audit(id, actor, action, ref, at)`. Chaque `add*`, `delete*`, `set*`, `cancel*` appelle `audit`.
  - Validation commune : texte/titre trimé, non vide, ≤ 1 000 caractères, sinon `throw new Error("Texte invalide")` ; `due_at`/`starts_at` entier fini > 0, sinon `throw new Error("Date invalide")`.

- [ ] **Step 1: Test `worker/pm-store.test.ts`** (écrit d'abord, rouge) : `addNote` puis `listNotes` renvoie la note avec `author`; `addTask` sans `due_at` donne `due_at === null`; `setTaskStatus(id, "done")` puis `listTasks("open")` ne la contient plus; `addReminder` avec `text: "   "` rejette « Texte invalide »; `addReminder` avec `due_at: NaN` rejette « Date invalide »; `addReminder` avec un texte de 1 001 caractères rejette; `cancelReminder` sur un rappel `sent` ne le change pas; `listEvents(db, from)` omet les événements antérieurs à `from` et trie par `starts_at`; chaque écriture ajoute une ligne `pm_audit` (compter les lignes).
- [ ] **Step 2: Run** `pnpm vitest run worker/pm-store.test.ts` → FAIL (module absent).
- [ ] **Step 3: Écrire `worker/d1/pm.sql`** idempotent (`CREATE TABLE IF NOT EXISTS`) pour `pm_notes`, `pm_tasks`, `pm_events`, `pm_reminders`, `pm_audit` avec les colonnes des types ci-dessus (`status` avec `CHECK`, temps en `INTEGER` ms), index `idx_pm_reminders_due ON pm_reminders(status, due_at)`. Étendre `fakeWaDb()` pour exécuter aussi `pm.sql` (deux fois, comme `wa.sql`).
- [ ] **Step 4: Implémenter `pm-store.ts`** avec les signatures ci-dessus, requêtes préparées avec `bind`, `RETURNING id` pour les ajouts (même style que `wa-store.ts`).
- [ ] **Step 5: Run** `pnpm vitest run worker/pm-store.test.ts worker/wa-store.test.ts` → PASS.
- [ ] **Step 6: Commit** `feat(pm): schema D1 et couche pm-store`.

### Task 2: Heure Casablanca

**Files:**
- Create: `worker/pm-time.ts`, `worker/pm-time.test.ts`

**Interfaces:**
- Produces:
  - `casablancaToMs(local: string): number | null` — entrée `YYYY-MM-DDTHH:mm` (heure murale Casablanca), `null` si format invalide ou date inexistante.
  - `formatCasablanca(ms: number): string` — `fr-FR`, fuseau `Africa/Casablanca`, ex. « sam. 20 déc., 17:00 ».
  - `msToLocalInput(ms: number): string` — `YYYY-MM-DDTHH:mm` Casablanca (pour `<input type="datetime-local">`).

- [ ] **Step 1: Test** : `casablancaToMs("2026-12-20T18:00")` vaut `Date.UTC(2026,11,20,17,0)` (UTC+1) ; `casablancaToMs("2027-02-15T18:00")` vaut `Date.UTC(2027,1,15,18,0)` (Ramadan, UTC+0) ; `casablancaToMs("pas une date")`, `"2026-13-40T99:00"` et `"2026-02-30T10:00"` valent `null` ; `msToLocalInput(casablancaToMs(x)!) === x` pour les deux dates ci-dessus.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implémenter** avec `Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", … hourCycle: "h23" })` : deviner l'instant en UTC, mesurer l'offset réel à cet instant via `formatToParts`, corriger, puis revérifier l'aller-retour (rejette 30 février).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(pm): helpers heure Casablanca`.

### Task 3: Envoi des rappels par le cron

**Files:**
- Create: `worker/pm-reminders.ts`, `worker/pm-reminders.test.ts`
- Modify: `worker/index.ts` (méthode `scheduled`, appel à chaque tick, hors du bloc `'5 23 * * *'`, dans un `try/catch` qui logge `[cron] pm reminders failed`)

**Interfaces:**
- Consumes: `getGroup`, `enqueue` de `./wa-store`; `formatCasablanca` de `./pm-time`.
- Produces: `sendDueReminders(db: D1Like, now: number): Promise<number>` — nombre de rappels mis en file.

- [ ] **Step 1: Test** (avec `fakeWaDb`, groupe posé par `setGroup`) : un rappel échu devient `sent` et `wa_outbox` contient `Rappel : <texte>` ; un second appel renvoie 0 et n'ajoute rien ; deux appels `Promise.all` ne donnent qu'une ligne en file ; un rappel futur n'est pas envoyé ; sans groupe, le rappel reste `pending` et `wa_outbox` est vide ; un rappel `cancelled` n'est jamais envoyé.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implémenter** : sélectionner les `pending` avec `due_at <= now` (max 20 par passage), pour chacun `UPDATE pm_reminders SET status='sent', sent_at=? WHERE id=? AND status='pending' RETURNING id` ; n'appeler `enqueue` que si une ligne est renvoyée. Sortir tôt si pas de groupe.
- [ ] **Step 4: Run** `pnpm vitest run worker/pm-reminders.test.ts worker/wa-container.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(pm): rappels envoyés par le cron */5`.

### Task 4: Route admin `/api/pm-admin`

**Files:**
- Create: `worker/admin-auth.ts`, `worker/pm-admin.ts`, `worker/pm-admin.test.ts`
- Modify: `worker/wa-admin.ts` (importer `Auth` et `defaultAuth` de `admin-auth.ts`, supprimer la copie locale), `worker/index.ts` (brancher `handlePmAdminRequest` après `handleWaAdminRequest`)

**Interfaces:**
- Produces:
  - `admin-auth.ts` : `type Auth = (r: Request, e: Env) => Promise<{ role: string; isDemo?: boolean } | null>`; `defaultAuth: Auth`; `isAdmin(user): boolean` (admin ou super_admin, non démo).
  - `handlePmAdminRequest(request, env, cors, auth = defaultAuth): Promise<Response | null>` — `GET /api/pm-admin` renvoie `{ notes, tasks, events, reminders }` ; `POST` avec `{ action }` parmi `note:add`, `note:delete`, `task:add`, `task:status`, `task:delete`, `event:add`, `event:delete`, `reminder:add`, `reminder:cancel`. Les dates arrivent au format `YYYY-MM-DDTHH:mm` (Casablanca) converties par `casablancaToMs` ; `author`/`actor` = `admin:<user.id ou email>`.

- [ ] **Step 1: Test** (auth injectée) : sans utilisateur 403 ; rôle `member` 403 ; `isDemo` 403 ; GET renvoie les quatre listes ; `reminder:add` avec `due: "2026-12-20T18:00"` stocke `due_at` = `Date.UTC(2026,11,20,17,0)` ; `reminder:add` avec date invalide 400 ; action inconnue 400 ; JSON invalide 400 ; `wa-admin.test.ts` reste vert.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implémenter** en suivant la structure de `wa-admin.ts` (même helper `json`, mêmes en-têtes, `try/catch` → 500 « Erreur serveur »).
- [ ] **Step 4: Run** `pnpm vitest run worker/pm-admin.test.ts worker/wa-admin.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(pm): route admin /api/pm-admin`.

### Task 5: Pages admin

**Files:**
- Create: `client/src/features/ops/admin/pm/pm-api.ts`, `pm-format.ts`, `pm-format.test.ts`, `AdminNotes.tsx`, `AdminCalendrier.tsx`, `AdminTachesRappels.tsx`
- Modify: `client/src/features/ops/admin/AdminRoutes.tsx` (routes `/admin/notes`, `/admin/calendrier-equipe`, `/admin/taches` et leurs variantes `/admin3/…`), `_shell/adminRouteMap.ts` (entrées de menu, libellés, mapping route → id, dans le groupe « Système » à côté de WhatsApp)

**Interfaces:**
- Produces: `pm-api.ts` : `pmCall(method: "GET" | "POST", body?: unknown): Promise<any>` (même ENDPOINT/Authorization que `AdminWhatsapp.tsx`, même gestion d'erreur) ; `pm-format.ts` : `dueLabel(dueAt: number | null, now = Date.now()): string` (« en retard », « aujourd'hui 18:00 », « sans échéance »), fuseau Casablanca.
- Chaque page est enveloppée de `RequireRole` comme `AdminWhatsapp`.

- [ ] **Step 1: Test `pm-format.test.ts`** : `dueLabel(null)` = « sans échéance » ; échéance passée = « en retard » ; échéance du jour contient « aujourd'hui ».
- [ ] **Step 2: Run** `pnpm vitest run client/src/features/ops/admin/pm/pm-format.test.ts` → FAIL.
- [ ] **Step 3: Implémenter** `pm-format.ts` puis `pm-api.ts`, puis les trois pages (formulaire d'ajout, liste, bouton supprimer/terminé/annuler, `toast` d'erreur ; `<input type="datetime-local">` converti par la valeur brute `YYYY-MM-DDTHH:mm` envoyée telle quelle au Worker).
- [ ] **Step 4: Run** `pnpm vitest run client/src/features/ops/admin/pm` puis `pnpm check` : aucune erreur nouvelle sur les fichiers listés (comparer au total de 21).
- [ ] **Step 5: Commit** `feat(pm): pages admin notes, calendrier, tâches et rappels`.

### Task 6: Mise en service (avec l'utilisateur)

- [ ] **Step 1:** Demander l'accord, puis `npx wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/pm.sql`.
- [ ] **Step 2:** Demander l'accord, puis `pnpm build:cloudflare && npx wrangler deploy --env=""` depuis le worktree.
- [ ] **Step 3:** Vérifier : `GET /api/pm-admin` répond 403 sans jeton ; créer un rappel à +6 min depuis la page ; il arrive dans le groupe au passage du cron suivant.
