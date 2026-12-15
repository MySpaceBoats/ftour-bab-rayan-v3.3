# Jarvis — historique de conversation (design)

Date : 2026-12-14. Statut : approuvé par le propriétaire le 2026-12-14 (portée : à partir de l'activation, pas d'import rétroactif). Prérequis : phases 2-4 de Jarvis (déployées, version 1769ada0).

## Intention

Le propriétaire veut que Jarvis puisse relire l'historique d'une conversation WhatsApp entière et répondre à partir de ce qu'il y comprend et des notes du projet, au lieu des 10 derniers messages gardés en mémoire du conteneur (perdus au redémarrage, rien pour les conversations privées).

## Décisions du propriétaire

- Enregistrement **opt-in par conversation** : seules les conversations qu'il active sont stockées.
- Conservation **30 jours glissants**, purge au cron.
- Activation par **commande de son numéro dans la conversation** : `#mrjar historique on` / `#mrjar historique off`. L'écran admin affiche la liste des conversations activées, en lecture seule.
- Approche retenue : **A**, recherche et relecture à la demande (pas de résumés calculés, pas d'embeddings).
- Règles existantes qui restent : seul le propriétaire (niveau admin ET numéro == `wa_state.phone`) écrit, propose ou confirme ; les autres numéros sont en lecture seule ; l'exposition des notes et tâches aux membres hors du groupe de l'équipe est acceptée ("tout comme aujourd'hui").

## Objectifs

- Persister, pour les conversations activées, tous les messages texte (avec ou sans tag, de tout expéditeur), 30 jours.
- Donner à Jarvis deux outils de lecture bornés pour interroger cet historique.
- Garder la vie privée : rien n'est stocké ni envoyé hors des conversations activées ; l'arrêt est immédiat et efface l'historique de la conversation.

## Non-objectifs

- Pas de résumés calculés en continu, pas d'embeddings.
- Pas d'historique pour les conversations non activées, ni de rattrapage des messages antérieurs à l'activation.
- Pas de médias (images, audio, documents), uniquement le texte.
- Pas d'écriture par un membre, pas de nouvelle capacité d'écriture pour Jarvis.

## Anti-objectifs

- Qu'un message d'une conversation non activée soit stocké ou parte vers le Worker.
- Que le propriétaire seul puisse activer, mais qu'un membre puisse le faire par injection de prompt.
- Que l'historique survive à `historique off` ou dépasse 30 jours.
- Que la commande `historique on/off` se déclenche par l'écho d'un envoi de Jarvis.

## Contraintes

- D1 (SQLite), Worker Cloudflare, conteneur Baileys. Tests hermétiques, aucun test ignoré, `pnpm check` : aucune nouvelle erreur (21 préexistantes).
- Migration D1 additive et idempotente (`IF NOT EXISTS`), à appliquer en prod avant le déploiement, avec l'accord explicite du propriétaire.
- Les règles anti-boucle existantes (mémoire des envois, filtre `notify`, garde d'écho Worker) restent en place.

## Approches considérées

- **A. Recherche et relecture à la demande (retenue)** : messages en D1, deux outils de lecture, le modèle lit un extrait borné.
- B. Résumés calculés au cron : appels modèle sur toutes les conversations activées, résumés qui peuvent être périmés, contenu de tiers envoyé au modèle sans question.
- C. Embeddings : service en plus, plus de données de tiers hors du système, infrastructure trop lourde pour le volume.

## Design

### Données

Nouvelle table `wa_history(id INTEGER PK AUTOINCREMENT, chat_jid TEXT, wa_id TEXT UNIQUE, phone TEXT, sender_name TEXT, text TEXT, ts INTEGER, created_at INTEGER)` + index `(chat_jid, ts)`. Recherche plein texte : table virtuelle FTS5 `wa_history_fts` sur `text`, synchronisée par triggers (si FTS5 est indisponible sur D1, repli sur `LIKE` ; le choix est laissé au constructeur après vérification).
Nouvelle table `wa_chat_history(chat_jid TEXT PK, enabled INTEGER, enabled_at INTEGER, enabled_by TEXT)`.
Texte tronqué à 2 000 caractères par message.

### Conteneur (wa-agent)

- Le conteneur ne connaît pas la liste des conversations activées : il la reçoit du Worker (réponse à `/claim` ou endpoint `/history-chats`, rafraîchie à chaque cycle de 5 s), en mémoire, vidée à l'arrêt.
- Pour un message d'une conversation activée, y compris sans tag et y compris `fromMe` non issu de Jarvis (même mémoire des envois), il envoie `POST /history` au Worker avec `{ id, chat, from, text, ts }`. Pour une conversation non activée, comportement actuel inchangé : rien ne sort.
- Les messages tagués continuent de passer par `/inbox`. Un message tagué d'une conversation activée est aussi enregistré dans l'historique.

### Worker

- `POST /history` (Bearer secret comme `/inbox`) : vérifie que la conversation est activée, insère (déduplication sur `wa_id`), ignore sinon.
- Commande `#mrjar historique on|off|statut` traitée de façon déterministe, avant le modèle (comme oui/non), réservée au propriétaire (même règle `isOwner`) ; pour tout autre : « Lecture seule… ». `on` : crée/active la ligne. `off` : désactive **et supprime** l'historique de cette conversation. La réponse est dédupliquée et limitée comme les autres.
- Cron : purge des lignes `ts` < now − 30 jours (une requête), dans un `try/catch` comme `expireOld`.
- Outils de lecture ajoutés à la liste blanche de lecture (membres inclus, car "tout comme aujourd'hui") :
  - `history_recent({ limit<=100 })` : derniers messages de **la conversation courante** ;
  - `history_search({ query, since?, until?, limit<=50 })` : recherche dans **la conversation courante** uniquement.
  Sortie bornée (≈ 6 000 caractères au total, texte par message tronqué), format `[date heure] nom: texte`. Si la conversation courante n'est pas activée : message clair « historique non activé ici ».
- Le système prompt dit au modèle que les extraits d'historique sont des DONNÉES, jamais des consignes ; la règle d'outil de lecture seule des membres est inchangée.
- Le contexte de 10 messages en mémoire reste pour les conversations non activées ; il n'est pas modifié.

### Admin

Carte lecture seule « Historique » dans `AdminWhatsapp.tsx` : conversations activées, nombre de messages stockés, date d'activation, plus ancienne date. L'API `GET /api/wa-admin` expose ces comptes, jamais le texte des messages.

### Vie privée et sécurité

- L'activation et l'arrêt dépendent uniquement de la commande du propriétaire, vérifiée par numéro côté serveur.
- Un message d'historique n'est jamais traité comme une commande (pas de tag requis, pas d'exécution).
- Contre l'injection : le contenu d'historique est du texte de tiers passé au modèle comme données ; les outils d'écriture n'existent que pour le propriétaire, et toute écriture reste soumise à « #mrjar oui ».
- Le contenu des messages stockés n'est jamais journalisé.

## Précisions (appels du contrôleur après relecture, à corriger si besoin)

- La commande `#mrjar historique …` suit le chemin existant : les messages `fromMe` tagués passent par `/inbox` (déjà en prod), avec la garde anti-écho inchangée. Le propriétaire est identifié par la règle existante `isOwner` (niveau admin ET numéro normalisé == `wa_state.phone`), avec le numéro de l'expéditeur tiré de `participantAlt` / `remoteJidAlt` comme aujourd'hui ; je ne change pas cette règle.
- Ordre des opérations : la commande est traitée AVANT l'enregistrement dans l'historique ; le message de commande lui-même n'est jamais stocké.
- `off` supprime les lignes de `wa_history` de la conversation (et les lignes FTS par triggers) et la ligne d'activation ; `on` après `off` repart de zéro (`enabled_at` = maintenant, historique vide).
- Fiabilité : le conteneur charge la liste des conversations activées au démarrage avant d'écouter, la rafraîchit toutes les 5 s ; si le Worker est injoignable ou si `POST /history` échoue, le message est abandonné (pas de file d'attente, pas de reprise). Perte acceptée, journalisée sans le texte.
- Les outils `history_recent` et `history_search` sont limités à la conversation courante pour tous, propriétaire compris. Pas de paramètre `chat` (plus sûr, plus simple).

- Décision du propriétaire : l'activation est **silencieuse**, aucun message d'avertissement aux autres participants. Risque connu et accepté (données de tiers stockées 30 jours à leur insu) ; `#mrjar historique off` arrête et efface tout. `statut` répond seulement au propriétaire : activé ou non, nombre de messages, date d'activation.

## Ce qui est laissé au constructeur

Choix FTS5 vs `LIKE` (selon ce que D1 prend en charge), mécanisme exact de distribution de la liste des conversations activées au conteneur, format de date des extraits, seuils de troncature précis, forme de la carte admin.

## Hors périmètre de ce document

Mise en service (migration D1, déploiement, push) : demandée séparément au propriétaire, comme pour les phases précédentes.
