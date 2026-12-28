# Jarvis (#mrjar) — assistant d'équipe WhatsApp + gestion de projet — design

## Intention
L'équipe du backoffice Ftour Bab Rayan travaille dans un groupe WhatsApp. Jarvis y est présent comme un membre : on l'appelle avec `#mrjar`, il répond dans le groupe. Il garde les notes du groupe, tient le calendrier d'équipe, envoie des rappels, lit les chiffres du backoffice et exécute des actions (backoffice, puis site) sur commande. Même concept que l'assistant du ComBoard Brighter Minds (`comboard/worker/agent.js`, `social/wa`, `tasks.js`, `team.js`), adapté à Ftour.

## Objectifs
- Le groupe devient le point d'entrée : une commande `#mrjar …` suffit.
- Notes, tâches, événements et rappels vivent en base (D1) et sont visibles et modifiables dans l'admin.
- Les écritures sensibles ne s'exécutent qu'après un « OUI » d'un membre autorisé.
- Tout est tracé (qui, quoi, quand).

## Hors périmètre
- Le Superassistant actuel (`worker/superassistant.ts`, super_admin, GitHub/terminal) reste tel quel. Jarvis est un autre assistant, pour une équipe non technique.
- Pas d'envoi de masse (e-mails, WhatsApp aux visiteurs ou clients). Jarvis écrit seulement dans le groupe configuré et en réponse aux membres.
- Pas de lecture ni de stockage des messages du groupe non adressés à Jarvis (voir Vie privée).
- Pas d'API officielle Meta (groupes trop limités).

## À éviter (échec même si ça marche techniquement)
- Une action destructrice ou publique exécutée sur un message ambigu ou venu d'un numéro inconnu.
- Le numéro de Jarvis banni par WhatsApp (envois trop rapides ou trop nombreux).
- Une injection de prompt : le texte du groupe et les données lues sont des données, jamais des consignes.

## Contraintes
- Projet : tests hermétiques (`pnpm test` hors ligne), pas de test ignoré, `pnpm check` propre, pas de montée de version majeure, aucune régression sur les parcours publics.
- Worker Cloudflare + D1 (`DB`) ; l'agent WhatsApp ne peut pas tourner dans le Worker (connexion WebSocket longue).
- Un numéro WhatsApp dédié à Jarvis est nécessaire (blocage possible, protocole non officiel).

## Approches considérées
1. **Agent WhatsApp Web (Baileys) comme le comboard — retenue (choix de l'utilisateur).** Lit et écrit dans un groupe. Demande un hôte toujours allumé et un scan QR. Risque de blocage du numéro, limité par un plafond d'envois et des pauses.
2. API Cloud officielle de Meta : sans risque de blocage ni hébergement, mais gestion des groupes limitée. Écartée.
3. Bot Telegram ou Slack à la place : plus simple et fiable, mais l'équipe est sur WhatsApp. Écartée.

## Architecture

### 1. Module WhatsApp
- **Agent** (`wa-agent/`, dérivé de `comboard/social/wa/server.mjs`) : Baileys, une instance, un numéro. Ne parle qu'au Worker, par tirage (pull) : il récupère les messages à envoyer et remonte les messages reçus. Sa session (clés) est sauvegardée chiffrée par le Worker, comme `state_save/state_load` du comboard.
- **Worker** : `worker/wa-agent.ts` (routes `/api/wa-agent/*`, secret partagé, jamais ouvertes au public) et `worker/wa-admin.ts` (routes admin : statut, QR, choix du groupe, liste des autorisés, pause).
- **Sécurité d'envoi** (port de `safe.mjs`) : délai de frappe simulé, plafond quotidien progressif, coupe-circuit après échecs ou 403.
- **Tables D1** : `wa_state` (statut, numéro, session chiffrée), `wa_group` (jid du groupe activé), `wa_member` (téléphone, nom, niveau `member|admin`, lien optionnel vers un utilisateur admin), `wa_inbox` (message taggé, expéditeur, statut de traitement), `wa_outbox` (texte, cible, statut, tentatives).
- **Déclencheur** : un message du groupe activé contenant `#mrjar` (insensible à la casse). Les DM et les autres groupes sont ignorés.
- **Rôles** : un numéro absent de `wa_member` reçoit une réponse de refus polie, sans action.

### 2. Module gestion de projet (modèle comboard `tasks.js`, `team.js`)
- Tables : `pm_notes`, `pm_tasks` (titre, responsable, échéance, statut), `pm_events` (calendrier d'équipe), `pm_reminders` (échéance, cible, texte, envoyé ou non).
- Rappels : déclencheur cron `*/5 * * * *` (à ajouter à `wrangler.toml`, le cron actuel est quotidien) qui met en file `wa_outbox`. Fuseau `Africa/Casablanca` explicite (le comboard utilise UTC et le note comme limite).
- Admin (`client/src/features/ops/admin/`) : pages Notes, Calendrier d'équipe, Tâches et rappels, WhatsApp (QR, statut, groupe, autorisés). Mêmes composants et rôles `RequireRole` que les pages existantes.

### 3. Jarvis (agent)
- Réutilise la boucle d'outils de `worker/superassistant.ts` (`call`, `runAgent`), extraite dans un module partagé. Pas de duplication.
- Prompt système séparé, calqué sur celui du comboard : français simple, sans jargon, courtes listes, prochaine étape proposée, données non fiables.
- **Outils de lecture** : chiffres agrégés du backoffice (réservations, dons, bénévoles, commandes, par édition), jamais de noms, e-mails ni téléphones. Lecture seule via D1.
- **Outils projet** (écriture directe, faible risque) : créer ou modifier note, tâche, événement, rappel.
- **Outils d'action backoffice** (écriture proposée) : liste fermée et typée, ajoutée au fur et à mesure (pas de SQL libre en écriture).
- **Outils site** : passent par les outils GitHub existants (branche + PR), sur tous les dépôts des comptes de `GITHUB_OWNERS` (MySpaceBoats, reda-sebbani) via le paramètre `repo`. Niveau `admin` obligatoire, « OUI » obligatoire, aucune publication directe.
- **Confirmation** : toute écriture sensible crée une ligne `jarvis_actions` (payload, auteur, expire en 10 min, `pending|done|cancelled|expired`). Jarvis la résume dans le groupe. Un « OUI » de l'auteur (ou d'un `admin`) l'exécute une seule fois. Jamais dit « c'est fait » avant.
- **Limites** : 10 commandes par minute par expéditeur, 8 appels d'outils par commande, historique court.

### 4. Vie privée
- Seuls les messages contenant `#mrjar` sont enregistrés (`wa_inbox`). Pour les commandes comme « note ce qui vient d'être dit », l'agent joint les 10 messages précédents au moment de la commande, sans les enregistrer ensuite.
- Purge de `wa_inbox` à 90 jours. Notes et tâches restent jusqu'à suppression.
- Les membres du groupe sont informés (message d'épinglage proposé dans l'admin).

### 5. Modèle IA
Écriture et appels d'outils fiables demandent mieux que les modèles gratuits du Superassistant. Par défaut un modèle payant bon marché via OpenRouter (comme `deepseek/deepseek-v4-flash` du comboard), réglé par `JARVIS_MODEL`, clé `OPENROUTER_API_KEY` en secret Worker.

## Phases livrables séparément
1. Module WhatsApp : agent, routes, page admin (QR, statut, groupe, autorisés). Jarvis répond « présent » à `#mrjar`.
2. Gestion de projet : tables, API, pages admin, rappels par cron.
3. Jarvis lecture + outils projet : notes, calendrier, rappels, chiffres, depuis le groupe.
4. Actions backoffice avec confirmation « OUI », puis actions site via PR.

## Tests (hermétiques)
- Analyse du déclencheur `#mrjar`, refus des numéros inconnus, ignorer les DM et autres groupes.
- File `wa_outbox` : plafond quotidien, coupe-circuit, pas de double envoi.
- Cron de rappels : fuseau Casablanca, rappel envoyé une seule fois.
- `jarvis_actions` : expiration, exécution unique, refus si l'expéditeur n'est pas l'auteur ou un `admin`.
- Boucle d'outils avec `fetch` simulé ; injection dans un message du groupe sans effet sur les outils.
- Hors test automatique : connexion WhatsApp réelle, qualité du modèle, parcours navigateur.

## Mes appels (à corriger)
- Hôte de l'agent : Cloudflare Container (choix de l'utilisateur, remplace mon hypothèse d'un Docker sur Mac/VPS). Il s'endort sans activité : un cron toutes les 5 minutes le réveille. Disque éphémère : la session WhatsApp est restaurée depuis D1 à chaque démarrage. Un seul conteneur.
- Modèle payant par défaut (section 5).
- Enregistrement limité aux messages taggés + 10 messages de contexte (section 4).
- Cron toutes les 5 minutes (réveil du conteneur, puis rappels en phase 2).
- Un seul groupe activé à la fois en v1.

## Laissé au constructeur
Noms exacts des routes et colonnes, découpage des composants admin, format du résumé de confirmation, liste initiale des actions backoffice de la phase 4 (à choisir avec l'équipe).

## Phase 4 bis : Cloudflare et Resend (propriétaire seule)
- Module `worker/jarvis-ext.ts`. Secrets Worker : `CLOUDFLARE_API_TOKEN` (jeton limité : Workers Scripts, Pages, Cache Purge en lecture/écriture), `CLOUDFLARE_ACCOUNT_ID`, `RESEND_API_KEY` (existe déjà).
- Lecture (outils `cf_status`, `email_log`, comptés comme lecture de contenu tiers : plus d'écriture dans la même commande) : versions du Worker et déploiements du site ; derniers e-mails et statut de livraison.
- Actions proposées puis confirmées par « oui » : `cf_purge_cache`, `cf_rollback {version_id}` (version récente seulement), `site_deploy` (workflow GitHub), `email_send {to, subject, text}` (un destinataire, expéditeur fixe, texte complet dans la proposition), `email_retry {email_id}` (même contenu, un seul destinataire).
