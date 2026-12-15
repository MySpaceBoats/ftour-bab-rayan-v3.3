# Jarvis — accès complet aux données de l'association (propriétaire seule)

Date : 2026-12-14. Statut : approuvé par le propriétaire le 2026-12-14. Court (petit changement).

## Intention
Le propriétaire veut que Jarvis réponde sur tout Ftour Bab Rayan, y compris par personne (ex. « quel bénévole est venu le plus de jours ? »). Aujourd'hui l'outil `chiffres` ne donne que des totaux et Jarvis répond « je n'ai pas cette info ».

## Décisions du propriétaire
- Accès complet **pour elle seule** (niveau `admin` de Jarvis = propriétaire de la ligne, règle `isOwner` existante). Les membres gardent `chiffres`, notes, tâches, événements, rappels, historique de la conversation.

## Objectifs
- Outils `query_db` (SELECT en lecture seule sur D1, réutilise `readOnlySql` de `superassistant-tools.ts`) et `db_schema` (tables, puis colonnes d'une table) pour le propriétaire seule.
- Le prompt du propriétaire ne dit plus « totaux agrégés » ; il interdit d'inventer un chiffre.
- Dans un groupe (`@g.us`), Jarvis n'affiche ni téléphone ni e-mail sauf demande explicite ; en message privé tout est permis (consigne de prompt, pas un blocage technique).

## Non-objectifs / anti-objectifs
- Aucune écriture en base ; rien pour les membres ; pas de requêtes préfaites par domaine.
- Qu'un secret (session WhatsApp, jetons, hash de mots de passe, jetons QR/paiement, journal d'actions) atteigne le modèle externe ou WhatsApp.

## Design
- Nouveau module `worker/jarvis-db.ts` : garde SQL, assainissement des lignes, schéma, exécution bornée.
- Garde : `readOnlySql` puis refus si la requête mentionne une table protégée (`wa_state`, `hub_login_tokens`, `hub_sessions`, `hub_account_tokens`, `hub_credentials`, `hub_auth_attempts`, `t_reservation_payment_tokens`, `t_qr_tokens`, `t_feedback_campaign_recipients`, `jarvis_actions`), `sqlite_*`, `pragma_*`, ou un identifiant contenant `password|token|secret|session|hash`. Les lignes renvoyées perdent toute clé de ce type (cas `SELECT *`). Meilleur effort, défense en profondeur.
- Bornes : 200 lignes, 6 000 caractères au total.
- Injection : après un `query_db`, comme après `history_*`, les outils hors `READ_ONLY_TOOLS` sont refusés pour le reste de la commande (une base remplie par des formulaires publics contient du texte de tiers).
