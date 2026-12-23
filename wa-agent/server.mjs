// Agent WhatsApp (Baileys, protocole WhatsApp Web non officiel) tournant dans un Cloudflare Container.
// ponytail: un seul numéro, tous les chats (le Worker filtre) ; test manuel uniquement (connexion WhatsApp réelle).
// Parle au Worker via /api/wa-agent/* (Bearer SECRET). La session (fichiers d'auth) est restaurée depuis le Worker au démarrage
// et renvoyée (PUT /session) quand elle change : le disque du conteneur est éphémère.
import http from 'node:http';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import makeWASocket, { ALL_WA_PATCH_NAMES, Browsers, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, jidNormalizedUser, useMultiFileAuthState } from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { authSnapshot } from './auth-hash.mjs';
import { handleMail, loadBoxes } from './mail.mjs';
import { deliverBatch } from './deliver.mjs';
import { AUDIO_MAX_BYTES, FILE_MAX_BYTES, audioEntry, fileEntry, classifyMessage, chatContacts, contactEntries, createSentMemory, groupContacts, historyEntry, historySyncEntries, normalizeOwnJid, pushContext, sendRecorded, senderContacts, takeContext } from './context.mjs';

const { API, SECRET } = process.env;
const AUTH = '/tmp/wa-auth';
const logger = pino({ level: 'warn' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

let rawGroups = {}; // groupes + participants du dernier groupFetchAllParticipating
let sock = null, pushTimer = null, lastHash = '', restored = false;
let state = { status: 'starting', qr: null, phone: null, groups: undefined };
let loggedOut = false;
const buffers = new Map(); // contexte par groupe, en mémoire seulement
const sent = createSentMemory(); // envois récents de Jarvis (anti-boucle fromMe)
let disabledChats = new Set(); // pré-filtre : conversations en opt-out (autorité : le Worker)

async function call(path, method = 'POST', body) {
  const res = await fetch(`${API}/api/wa-agent${path}`, {
    method,
    headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Worker ${path} ${res.status}`);
  return res.json();
}

// Pousse l'état (status, qr, phone, groups) vers le Worker ; une erreur réseau n'arrête rien.
async function pushState(patch = {}) {
  state = { ...state, ...patch };
  try { await call('/state', 'POST', state); } catch (e) { console.error('état :', e.message); }
}

// Remplace la liste ; en cas d'erreur on garde l'ancienne (le Worker reste l'autorité). Aucun texte de message n'est loggé.
let historyOkAt = Date.now(), historyCheckedAt = 0;
async function refreshHistoryChats() {
  try { disabledChats = new Set((await call('/history-chats', 'GET')).disabled ?? []); historyOkAt = Date.now(); }
  catch (e) { console.error('history-chats :', e.message); if (Date.now() - historyOkAt > 60_000) disabledChats = new Set(); } // échec : après 60 s on vide le pré-filtre et on poste, le Worker tranche
}

// File de récupération du passé : un seul consommateur, 50 ms entre deux POST.
const historyQueue = [];
let draining = false;
// Notes vocales : file mémoire bornée, traitée séquentiellement en arrière-plan (ne bloque pas les messages texte). Perte acceptée.
const audioQueue = [];
let audioDraining = 0;
const AUDIO_PARALLEL = 3; // notes vocales transcrites 3 par 3 (une seule à la fois avant)
async function drainAudio() {
  while (audioDraining < AUDIO_PARALLEL && audioQueue.length) {
    audioDraining++;
    (async () => {
      try {
        for (let job; (job = audioQueue.shift()); ) {
          try {
            const buf = await downloadMediaMessage(job.m, 'buffer', {}, { logger, reuploadRequest: job.update });
            if (!buf?.length || buf.length > AUDIO_MAX_BYTES) { console.error('audio : taille refusée'); continue; }
            await call('/audio', 'POST', { ...job.entry, audio: buf.toString('base64') });
          } catch (e) { console.error('audio :', e.message); }
        }
      } finally { audioDraining--; }
    })();
  }
}

// Fichiers WhatsApp : un à la fois (jusqu'à 10 Mo en base64), file bornée à 5.
const fileQueue = [];
let fileDraining = false;
async function drainFiles() {
  if (fileDraining) return;
  fileDraining = true;
  try {
    for (let job; (job = fileQueue.shift()); ) {
      try {
        const buf = await downloadMediaMessage(job.m, 'buffer', {}, { logger, reuploadRequest: job.update });
        if (!buf?.length || buf.length > FILE_MAX_BYTES) { console.error('fichier : taille refusée'); continue; }
        await call('/file', 'POST', { ...job.entry, data: buf.toString('base64') });
      } catch (e) { console.error('fichier :', e.message); }
    }
  } finally { fileDraining = false; }
}

async function drainHistory() {
  if (draining) return;
  draining = true;
  try {
    for (let h; (h = historyQueue.shift()); ) {
      try { await call('/history', 'POST', h); } catch (e) { console.error('history sync :', e.message); }
      await wait(50);
    }
  } finally { draining = false; }
}

// Annuaire : file mémoire bornée (perte + log au-delà), lots de 200 postés séquentiellement. Jamais d'exception vers l'appelant.
const contactQueue = [];
let contactDraining = false;
const contactSeen = new Set();
const CONTACT_QUEUE_MAX = 5000, CONTACT_BATCH = 200;
async function drainContacts() {
  if (contactDraining) return;
  contactDraining = true;
  try {
    while (contactQueue.length) {
      const batch = contactQueue.splice(0, CONTACT_BATCH);
      try { await call('/contacts', 'POST', { contacts: batch }); } catch (e) { console.error('contacts :', e.message); }
      await wait(50);
    }
  } finally { contactDraining = false; }
}
function enqueueContacts(list) {
  try {
    for (const c of contactEntries(list)) {
      const key = `${c.jid}|${c.name}|${c.phone}`; // dédoublonnage : un historique répète le même expéditeur des milliers de fois
      if (contactSeen.has(key)) continue;
      if (contactSeen.size > 20000) contactSeen.clear();
      contactSeen.add(key);
      if (contactQueue.length >= CONTACT_QUEUE_MAX) { console.error('contacts : file pleine, contact ignoré'); break; }
      contactQueue.push(c);
    }
    drainContacts().catch((e) => console.error('contacts :', e.message));
  } catch (e) { console.error('contacts :', e.message); }
}
// Groupes déjà récupérés par le gestionnaire de connexion (state.groups) : on attend qu'ils soient posés, sans refaire d'appel WhatsApp.
async function collectGroups() {
  try {
    for (let i = 0; i < 60 && !(state.status === 'connected' && state.groups); i++) await wait(500);
    enqueueContacts(groupContacts(rawGroups));
  } catch (e) { console.error('contacts groupes :', e.message); }
}

// ---- Session ----
async function restoreAuth() {
  rmSync(AUTH, { recursive: true, force: true });
  mkdirSync(AUTH, { recursive: true });
  const { session } = await call('/session', 'GET');
  const files = session ? JSON.parse(session) : {};
  for (const [name, content] of Object.entries(files)) if (/^[\w.@:-]+$/.test(name)) writeFileSync(join(AUTH, name), content);
  restored = true; // jamais de PUT /session avant ce point : un dossier vide écraserait la session sauvegardée
}
// Pousse la session si le contenu des fichiers a changé (les clés Signal changent sans événement creds.update).
async function pushAuth() {
  if (loggedOut || !restored) return;
  try {
    const { session, hash, hasCreds } = authSnapshot(AUTH);
    if (!hasCreds || hash === lastHash) return;
    await call('/session', 'PUT', { session });
    lastHash = hash;
  } catch (e) { console.error('sauvegarde session :', e.message); }
}
const schedulePush = () => { clearTimeout(pushTimer); pushTimer = setTimeout(pushAuth, 5_000); };
setInterval(pushAuth, 30_000);

// ---- Connexion ----
async function connect() {
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH);
  const { version } = await fetchLatestBaileysVersion();
  // Historique complet + navigateur « Desktop » seulement à un nouveau jumelage : changer l'identité d'une session déjà jumelée casse la reconnexion.
  const pairing = !auth.creds?.me; // ponytail: `registered` reste faux pour une session liée par QR ; `me` est posé au jumelage
  sock = makeWASocket({ version, auth, logger, browser: Browsers.macOS(pairing ? 'Desktop' : 'Chrome'), markOnlineOnConnect: false, syncFullHistory: pairing });
  sock.ev.on('creds.update', async () => { await saveCreds(); schedulePush(); });
  sock.ev.on('connection.update', async (u) => {
    if (u.qr) await pushState({ status: 'qr', qr: await QRCode.toDataURL(u.qr, { margin: 1, width: 280 }), phone: null });
    if (u.connection === 'open') {
      rawGroups = await sock.groupFetchAllParticipating().catch(() => ({}));
      const groups = Object.values(rawGroups).map((g) => ({ jid: g.id, name: g.subject || g.name || '' }));
      await pushState({ status: 'connected', qr: null, phone: jidNormalizedUser(sock.user.id).split('@')[0].split(':')[0], groups });
      schedulePush();
      log('connecté');
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      log('fermeture, code', code);
      if (code === DisconnectReason.loggedOut) {
        loggedOut = true;
        for (let i = 0; i < 5; i++) {
          try { await call('/state', 'POST', { ...state, status: 'logged_out', qr: null, phone: null }); break; } catch (e) { console.error('état :', e.message); await wait(2_000); }
        }
        log('déconnecté depuis le téléphone : arrêt (re-jumelage via reset admin)');
        process.exit(0);
      }
      await pushState({ status: `reconnecting (${code ?? '?'}: ${String(u.lastDisconnect?.error?.message ?? '').slice(0, 60)})`, qr: null }); // ponytail: code visible dans wa_state, pas d'accès aux logs du conteneur
      setTimeout(() => connect().catch((e) => console.error('reconnexion :', e.message)), 3000);
    }
  });
  // Passé : WhatsApp n'envoie l'historique qu'au jumelage (nouveau QR). Posté en différé, séquentiel + pause : pas de rafale vers D1. Perte acceptée.
  sock.ev.on('messaging-history.set', ({ messages }) => {
    const entries = historySyncEntries({ messages, ownJid: normalizeOwnJid(sock.user?.id), sent, disabledChats });
    log('historique reçu :', entries.length, 'messages texte');
    for (const h of entries) historyQueue.push(h);
    drainHistory();
  });
  // Annuaire (écouteurs isolés, ne touchent ni connexion ni messages) : toute erreur est journalisée.
  sock.ev.on('contacts.upsert', (list) => { try { enqueueContacts(list); } catch (e) { console.error('contacts.upsert :', e.message); } });
  sock.ev.on('contacts.update', (list) => { try { enqueueContacts(list); } catch (e) { console.error('contacts.update :', e.message); } });
  sock.ev.on('messaging-history.set', ({ contacts, chats, messages }) => {
    try {
      if (contacts?.length) enqueueContacts(contacts);
      enqueueContacts(chatContacts(chats));
      for (const m of messages ?? []) enqueueContacts(senderContacts(m)); // noms (pushName) du passé
    } catch (e) { console.error('contacts historique :', e.message); }
  });
  sock.ev.on('chats.upsert', (chats) => { try { enqueueContacts(chatContacts(chats)); } catch (e) { console.error('chats.upsert :', e.message); } });
  sock.ev.on('connection.update', (u) => { try { if (u.connection === 'open') collectGroups(); } catch (e) { console.error('contacts groupes :', e.message); } });
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    const ownJid = normalizeOwnJid(sock.user?.id);
    for (const m of messages) {
      try { enqueueContacts(senderContacts(m)); } catch (e) { console.error('contacts expéditeur :', e.message); }
      const h = historyEntry({ type, m, ownJid, sent, disabledChats });
      if (h) { try { await call('/history', 'POST', h); } catch (e) { console.error('history :', e.message); } } // perte acceptée, pas de file
      let au = null;
      try { au = audioEntry({ type, m, ownJid, sent, disabledChats }); } catch (e) { console.error('audio :', e.message); } // isolé : jamais d'impact sur le traitement texte
      if (au) {
        if (audioQueue.length >= 20) console.error('audio : file pleine, vocal ignoré');
        else { audioQueue.push({ m, entry: au, update: sock.updateMediaMessage }); drainAudio(); }
      }
      let fe = null;
      try { fe = fileEntry({ type, m, ownJid, sent, disabledChats }); } catch (e) { console.error('fichier :', e.message); }
      if (fe) {
        if (fileQueue.length >= 5) console.error('fichier : file pleine, fichier ignoré');
        else { fileQueue.push({ m, entry: fe, update: sock.updateMediaMessage }); drainFiles(); }
      }
      const r = classifyMessage({ type, m, ownJid, sent });
      if (r.action === 'buffer') pushContext(buffers, r.group, r.text);
      else if (r.action === 'inbox') {
        const { id, group, from, text, self, quoted } = r.payload;
        const isGroup = group.endsWith('@g.us'); // les conversations privées ne partent jamais vers le modèle : ni tampon ni contexte
        try { await call('/inbox', 'POST', { id, group, from, text, ...(self === true ? { self: true } : {}), context: [...(isGroup ? takeContext(buffers, group) : []), ...(quoted ? [`Message cité par la demande : ${quoted}`] : [])] }); } catch (e) { console.error('inbox :', e.message); }
        if (isGroup) pushContext(buffers, group, text);
      }
    }
  });
}

// Resynchronisation à la demande : retélécharge l'état applicatif (contactAction -> contacts.upsert) et les groupes.
async function resyncContacts() {
  log('resync contacts demandée');
  await sock.resyncAppState(ALL_WA_PATCH_NAMES, true);
  rawGroups = await sock.groupFetchAllParticipating().catch(() => rawGroups);
  enqueueContacts(groupContacts(rawGroups));
}

// ---- Envoi : file du Worker, toutes les 5 s ----
async function loop() {
  for (;;) {
    await wait(700); // relève de la file d'envoi : 0,7 s (5 s avant) pour répondre vite, surtout au propriétaire
    if (Date.now() - historyCheckedAt > 10_000) { historyCheckedAt = Date.now(); refreshHistoryChats(); } // en arrière-plan : n'ajoute plus un aller-retour avant chaque relève
    if (loggedOut || state.status !== 'connected') continue;
    try {
      const { messages, resync } = await call('/claim', 'POST', {});
      if (resync) resyncContacts().catch((e) => console.error('resync contacts :', e.message));
      await deliverBatch({
        send: (m) => sendRecorded({ send: (g, c) => sock.sendMessage(g, c), sent }, m),
        report: (b) => call('/sent', 'POST', b),
        sleep: wait,
        log: console.error,
        before: async (m) => {
          await sock.sendPresenceUpdate('composing', m.group).catch(() => {});
          await wait(m.typingMs);
          await sock.sendPresenceUpdate('paused', m.group).catch(() => {});
        },
      }, messages ?? []);
    } catch (e) { console.error('claim :', e.message); }
  }
}

const mailBoxes = loadBoxes(process.env.MAIL_PASSWORDS);
http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  const m = req.method === 'POST' && /^\/mail\/([a-z]+)$/.exec(req.url ?? '');
  if (m) { // appelé par le Worker seulement (Bearer SECRET) ; corps JSON ≤ 100 Ko
    if (!SECRET || req.headers.authorization !== `Bearer ${SECRET}`) { res.writeHead(401); return res.end(); }
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 100_000) { res.writeHead(413); return res.end(); } }
    let body; try { body = raw ? JSON.parse(raw) : {}; } catch { res.writeHead(400); return res.end(); }
    const [status, out] = await handleMail(m[1], body, mailBoxes);
    res.writeHead(status, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(out));
  }
  res.writeHead(404); res.end();
}).listen(8080);

// Démarrage : sans session restaurée on ne se connecte pas (on écraserait la session sauvegardée par un QR neuf).
if (!API || !SECRET) { console.error('API et SECRET requis'); } else {
  for (;;) {
    try { await restoreAuth(); await refreshHistoryChats(); await connect(); break; } catch (e) { console.error('démarrage :', e.message); await wait(10_000); }
  }
  loop();
}
