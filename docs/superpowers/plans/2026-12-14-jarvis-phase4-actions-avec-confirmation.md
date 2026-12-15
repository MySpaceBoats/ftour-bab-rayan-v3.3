# Jarvis phase 4 — actions avec confirmation « OUI » Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jarvis propose des actions du backoffice et du site ; rien ne s'exécute sans un « OUI » explicite de l'auteur (ou d'un `admin`), une seule fois, avec trace.

**Architecture:** Table `jarvis_actions` (payload typé, expiration 10 min, statut). Un registre fermé d'actions (`jarvis-registry.ts`) : chaque entrée a un schéma de validation, un résumé lisible et un exécuteur. L'outil `propose_action` crée une ligne `pending` et Jarvis la résume dans le groupe. Le « OUI » / « NON » est reconnu de façon déterministe avant tout appel au modèle.

**Tech Stack:** TypeScript 5.9, Cloudflare Worker + D1, outils GitHub existants (`superassistant-tools.ts`), vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-jarvis-whatsapp-design.md` (section 3, « Confirmation », outils d'action et outils site). Prérequis : phase 3 livrée.

## Global Constraints

- Une écriture sensible ne s'exécute jamais sans confirmation ; Jarvis ne dit jamais « c'est fait » avant l'exécution réelle.
- Confirmation : `#mrjar oui` (ou `#mrjar oui 12`) ; seuls les messages avec le tag sont lus (règle de vie privée) ; l'auteur de la proposition ou un membre `admin` peut confirmer.
- Expiration : 10 minutes (`expires_at = created_at + 600 000`) ; statuts `pending|done|cancelled|expired`.
- Pas de SQL libre en écriture : liste fermée et typée d'actions.
- Actions « site » : niveau `admin` obligatoire, branche + pull request seulement, jamais de commit sur `main`, jamais de merge, chemins refusés par `WRITE_DENY`/`READ_DENY` de `superassistant-tools.ts`.
- Tests hermétiques, aucun appel réseau réel (GitHub simulé), aucun test ignoré ; `pnpm check` ≤ 21 erreurs (baseline).
- Ne rien pousser ni déployer sans accord explicite.

## Review Focus

- Double « OUI » rapproché (ou deux admins) sur la même action : une seule exécution (`UPDATE … WHERE status='pending'` conditionnel).
- « OUI » tardif après 10 minutes : l'action passe `expired`, rien n'est exécuté, Jarvis le dit.
- « OUI » d'un membre `member` qui n'est pas l'auteur : refusé poliment, l'action reste `pending`.
- « OUI » sans action en attente : réponse « Aucune action en attente. », rien d'autre.
- Payload hors schéma (capacité −5, jour inexistant, chemin `.github/workflows/x.yml`) : refusé dès la proposition, aucune ligne `pending` créée.
- L'exécuteur lève une erreur (GitHub 500) : statut `failed` visible, message « Échec : … », pas de statut `done`.

---

### Task 1: Table `jarvis_actions`

**Files:**
- Create: `worker/d1/jarvis.sql`, `worker/jarvis-actions.ts`, `worker/jarvis-actions.test.ts`
- Modify: `worker/wa-test-utils.ts` (charger aussi `jarvis.sql`)

**Interfaces:**
- Produces (`jarvis-actions.ts`) :
  - `type ActionStatus = "pending" | "done" | "cancelled" | "expired" | "failed"`
  - `type ActionRow = { id: number; kind: string; payload: string; summary: string; author_phone: string; author_level: "member" | "admin"; status: ActionStatus; created_at: number; expires_at: number; executed_at: number | null; result: string | null }`
  - `proposeAction(db, a: { kind: string; payload: unknown; summary: string; author: { phone: string; level: "member" | "admin" } }, now: number): Promise<number>`
  - `pendingFor(db, phone: string, now: number): Promise<ActionRow[]>` (les `pending` non expirées de ce numéro, récentes d'abord)
  - `claimForExecution(db, id: number, by: { phone: string; level: "member" | "admin" }, now: number): Promise<{ ok: true; row: ActionRow } | { ok: false; reason: "not_found" | "not_pending" | "expired" | "forbidden" }>` — marque `expired` si dépassée ; `forbidden` si `by` n'est ni l'auteur ni `admin` ; sinon passe atomiquement à `done` provisoire via `UPDATE … WHERE id=? AND status='pending' AND expires_at>?` (une seule ligne affectée gagne).
  - `finishAction(db, id: number, ok: boolean, result: string, now: number): Promise<void>` (`done` ou `failed`) ; `cancelAction(db, id, by, now)` ; `listActions(db, limit = 20): Promise<ActionRow[]>` ; `expireOld(db, now): Promise<number>`.

- [ ] **Step 1: Test** : proposer puis `claimForExecution` par l'auteur → `ok`, `expires_at - created_at === 600000` ; second `claimForExecution` → `not_pending` ; deux `claimForExecution` en parallèle → un seul `ok` ; après 10 min + 1 ms → `expired` et ligne `expired` ; membre non auteur → `forbidden`, la ligne reste `pending` ; `admin` non auteur → `ok` ; `expireOld` ne touche que les `pending` échues ; `finishAction(…, false, "boom")` donne `failed`.
- [ ] **Step 2: Run** `pnpm vitest run worker/jarvis-actions.test.ts` → FAIL.
- [ ] **Step 3: Écrire `jarvis.sql`** (idempotent, `CHECK` sur `status` et `author_level`, index `idx_jarvis_actions_pending ON jarvis_actions(status, expires_at)`), étendre `fakeWaDb`, implémenter `jarvis-actions.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(jarvis): table et cycle de vie des actions`.

### Task 2: Registre fermé d'actions

**Files:**
- Create: `worker/jarvis-registry.ts`, `worker/jarvis-registry.test.ts`

**Interfaces:**
- Consumes: `GhEnv`, `tools` de `./superassistant-tools` (appels `create_branch`, `write_file`, `open_pr` par nom, `allow = false`).
- Produces :
  - `type ActionDef = { minLevel: "member" | "admin"; validate(payload: unknown): { ok: true; payload: Record<string, unknown>; summary: string } | { ok: false; error: string }; run(env: GhEnv & { DB: D1Like }, payload: Record<string, unknown>): Promise<string> }`
  - `ACTIONS: Record<string, ActionDef>` avec **exactement** : `day_set_open` (`{ day: number (t_ramadan_days.id), open: boolean }` → `UPDATE t_ramadan_days SET is_open=?, updated_at=? WHERE id=?`, refuse un id inexistant), `day_set_capacity` (`{ day: number, capacity: number entier 0–2000 }`, refuse un id inexistant), `site_pr` (`minLevel: "admin"`, `{ title: string ≤ 120, files: { path: string, content: string ≤ 100 000 }[] 1–5 }` → crée `ai/jarvis-<id horodaté>`, écrit chaque fichier, ouvre la PR vers `main`, renvoie l'URL ; refuse tout chemin interdit avant toute écriture).
  - `validateAction(kind: string, payload: unknown, level: "member" | "admin", db: D1Like): Promise<{ ok: true; payload: …; summary: string } | { ok: false; error: string }>` (kind inconnu → erreur, niveau insuffisant → erreur).

- [ ] **Step 1: Test** : clés de `ACTIONS` égales à `["day_set_open","day_set_capacity","site_pr"]` ; `day_set_capacity` avec −5, 2001 et `1.5` refusés ; jour inexistant refusé ; `day_set_open` met `is_open` à 0 sur la bonne ligne seulement ; `site_pr` par un `member` refusé ; `site_pr` avec `.github/workflows/ci.yml` refusé sans aucune requête GitHub ; `site_pr` valide appelle (GitHub simulé via `fetch`) création de branche, écriture, PR dans cet ordre et renvoie l'URL de la PR ; aucune requête vers `main` en écriture.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implémenter** ; le résumé est une phrase française lisible (« Fermer le jour 12 aux inscriptions », « Ouvrir une PR « titre » (2 fichiers) »).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(jarvis): registre fermé d'actions backoffice et site`.

### Task 3: Proposer et confirmer depuis le groupe

**Files:**
- Modify: `worker/wa-core.ts` (ajouter `parseConfirmation`), `worker/jarvis-tools.ts` (outil `propose_action`), `worker/wa-agent.ts` (aiguillage « oui/non » avant le modèle)
- Test: `worker/wa-core.test.ts`, `worker/jarvis-tools.test.ts`, `worker/wa-agent.test.ts`

**Interfaces:**
- Produces :
  - `parseConfirmation(text: string): { verdict: "yes" | "no"; id?: number } | null` — sur le texte après `stripTag` : `oui`, `ok oui`, `OUI 12` → yes ; `non`, `annule 12` → no ; tout le reste (`oui mais…`, `ouiii`, `non merci je veux autre chose`) → `null`.
  - Outil `propose_action({ kind: string, payload: object })` ajouté à `jarvisTools` : valide avec `validateAction`, crée la ligne, renvoie au modèle le texte « Proposition #<id> en attente de confirmation ; dis à l'utilisateur de répondre « #mrjar oui » dans 10 minutes. » — il n'exécute rien.
  - Dans `handleInbound` (qui reçoit désormais aussi `env: GhEnv & { DB: D1Like }` pour exécuter les actions) : pour un membre, si `parseConfirmation` ≠ `null` → traitement déterministe (sans modèle) : `yes` → `claimForExecution`, puis `ACTIONS[kind].run`, puis `finishAction`, puis message « Fait : <résumé> » (ou « Échec : <erreur> ») ; `no` → `cancelAction` + « Annulé. » ; refus mappés : `expired` → « Cette action a expiré, redemande-la. », `forbidden` → « Seul l'auteur ou un admin peut confirmer. », `not_found`/aucune en attente → « Aucune action en attente. ». Sans `id`, la cible est l'action `pending` la plus récente de l'expéditeur.

- [ ] **Step 1: Tests** : `parseConfirmation` (cas ci-dessus) ; `propose_action` crée une ligne `pending` et **n'exécute pas** (la table `t_ramadan_days` reste inchangée) ; `propose_action` avec payload invalide renvoie l'erreur au modèle sans ligne créée ; bout en bout dans `handleInbound` : « #mrjar oui » par l'auteur exécute et enfile « Fait : … » une seule fois, répété il enfile « Aucune action en attente. » ; « #mrjar oui 7 » par un `member` non auteur → refus ; par un `admin` → exécuté ; « #mrjar oui » après expiration → message d'expiration ; aucun appel `fetch` vers le modèle pendant un « oui/non ».
- [ ] **Step 2: Run** `pnpm vitest run worker/wa-core.test.ts worker/jarvis-tools.test.ts worker/wa-agent.test.ts` → FAIL.
- [ ] **Step 3: Implémenter** ; mettre à jour le prompt système de `jarvis.ts` : « tu proposes, tu n'exécutes jamais ; ne dis jamais que c'est fait avant la confirmation ».
- [ ] **Step 4: Run** mêmes fichiers + `pnpm vitest run worker/jarvis.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(jarvis): proposer et confirmer par OUI`.

### Task 4: Expiration, trace et visibilité admin

**Files:**
- Modify: `worker/index.ts` (cron : `expireOld` à chaque tick, `try/catch`), `worker/wa-admin.ts` (`GET` renvoie aussi `actions: listActions(db)` sans `payload` brut, seulement `kind`, `summary`, `status`, auteur, dates), `client/src/features/ops/admin/AdminWhatsapp.tsx` (carte « Actions de Jarvis », lecture seule)
- Test: `worker/wa-admin.test.ts`, `worker/jarvis-actions.test.ts`

- [ ] **Step 1: Tests** : `GET /api/wa-admin` contient `actions` et aucune ligne n'expose `payload` ni `result` complet ; `expireOld` appelé deux fois est idempotent.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implémenter** ; la carte affiche statut en français (en attente, faite, annulée, expirée, échec), résumé, auteur, heure Casablanca (`formatCasablanca`).
- [ ] **Step 4: Run** `pnpm vitest run worker` + `pnpm check` (≤ 21 erreurs, aucune dans les fichiers touchés) → PASS.
- [ ] **Step 5: Commit** `feat(jarvis): expiration et journal des actions dans l'admin`.

### Task 5: Mise en service (avec l'utilisateur)

- [ ] **Step 1:** Demander l'accord, puis `npx wrangler d1 execute ftour-bab-rayan-prod-db --remote --file worker/d1/jarvis.sql`.
- [ ] **Step 2:** Pour `site_pr` : vérifier que `GITHUB_APP_*` ou `GITHUB_TOKEN` donne bien les droits Contents et Pull requests (les secrets `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY` existent déjà sur le Worker).
- [ ] **Step 3:** Demander l'accord, puis `pnpm build:cloudflare && npx wrangler deploy --env=""`.
- [ ] **Step 4:** Test dans le groupe : `#mrjar ferme le jour 12`, constater la proposition, `#mrjar oui`, vérifier `t_ramadan_days.is_open` et la ligne `done` dans l'admin ; refaire avec `#mrjar non`.
- [ ] **Step 5:** Valider avec l'équipe la liste d'actions de départ (`day_set_open`, `day_set_capacity`, `site_pr`) avant d'en ajouter d'autres ; chaque ajout = une entrée de `ACTIONS` + ses tests.
