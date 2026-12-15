// Agent WhatsApp (Baileys, protocole WhatsApp Web non officiel) tournant dans un Cloudflare Container.
// ponytail: un seul numéro, tous les chats (le Worker filtre) ; test manuel uniquement (connexion WhatsApp réelle).
// Parle au Worker via /api/wa-agent/* (Bearer SECRET). La session (fichiers d'auth) est restaurée depuis le Worker au démarrage
// et renvoyée (PUT /session) quand elle change : le disque du conteneur est éphémère.
import http from 'node:http';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import makeWASocket, { Browsers, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, jidNormalizedUser, useMultiFileAuthState } from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { authSnapshot } from './auth-hash.mjs';
import { deliverBatch } from './deliver.mjs';
import { AUDIO_MAX_BYTES, audioEntry, classifyMessage, createSentMemory, historyEntry, historySyncEntries, normalizeOwnJid, pushContext, sendRecorded, takeContext } from './context.mjs';

const { API, SECRET } = process.env;
const AUTH = '/tmp/wa-auth';
const logger = pino({ level: 'warn' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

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
let historyOkAt = Date.now();
async function refreshHistoryChats() {
  try { disabledChats = new Set((await call('/history-chats', 'GET')).disabled ?? []); historyOkAt = Date.now(); }
  catch (e) { console.error('history-chats :', e.message); if (Date.now() - historyOkAt > 60_000) disabledChats = new Set(); } // échec : après 60 s on vide le pré-filtre et on poste, le Worker tranche
}

// File de récupération du passé : un seul consommateur, 50 ms entre deux POST.
const historyQueue = [];
let draining = false;
// Notes vocales : file mémoire bornée, traitée séquentiellement en arrière-plan (ne bloque pas les messages texte). Perte acceptée.
const audioQueue = [];
let audioDraining = false;
async function drainAudio() {
  if (audioDraining) return;
  audioDraining = true;
  try {
    for (let job; (job = audioQueue.shift()); ) {
      try {
        const buf = await downloadMediaMessage(job.m, 'buffer', {}, { logger, reuploadRequest: job.update });
        if (!buf?.length || buf.length > AUDIO_MAX_BYTES) { console.error('audio : taille refusée'); continue; }
        await call('/audio', 'POST', { ...job.entry, audio: buf.toString('base64') });
      } catch (e) { console.error('audio :', e.message); }
    }
  } finally { audioDraining = false; }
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
      const groups = Object.values(await sock.groupFetchAllParticipating().catch(() => ({}))).map((g) => ({ jid: g.id, name: g.subject || g.name || '' }));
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
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    const ownJid = normalizeOwnJid(sock.user?.id);
    for (const m of messages) {
      const h = historyEntry({ type, m, ownJid, sent, disabledChats });
      if (h) { try { await call('/history', 'POST', h); } catch (e) { console.error('history :', e.message); } } // perte acceptée, pas de file
      let au = null;
      try { au = audioEntry({ type, m, ownJid, sent, disabledChats }); } catch (e) { console.error('audio :', e.message); } // isolé : jamais d'impact sur le traitement texte
      if (au) {
        if (audioQueue.length >= 20) console.error('audio : file pleine, vocal ignoré');
        else { audioQueue.push({ m, entry: au, update: sock.updateMediaMessage }); drainAudio(); }
      }
      const r = classifyMessage({ type, m, ownJid, sent });
      if (r.action === 'buffer') pushContext(buffers, r.group, r.text);
      else if (r.action === 'inbox') {
        const { id, group, from, text } = r.payload;
        const isGroup = group.endsWith('@g.us'); // les conversations privées ne partent jamais vers le modèle : ni tampon ni contexte
        try { await call('/inbox', 'POST', { id, group, from, text, context: isGroup ? takeContext(buffers, group) : [] }); } catch (e) { console.error('inbox :', e.message); }
        if (isGroup) pushContext(buffers, group, text);
      }
    }
  });
}

// ---- Envoi : file du Worker, toutes les 5 s ----
async function loop() {
  for (;;) {
    await wait(5_000);
    await refreshHistoryChats();
    if (loggedOut || state.status !== 'connected') continue;
    try {
      const { messages } = await call('/claim', 'POST', {});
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

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  res.writeHead(404); res.end();
}).listen(8080);

// Démarrage : sans session restaurée on ne se connecte pas (on écraserait la session sauvegardée par un QR neuf).
if (!API || !SECRET) { console.error('API et SECRET requis'); } else {
  for (;;) {
    try { await restoreAuth(); await refreshHistoryChats(); await connect(); break; } catch (e) { console.error('démarrage :', e.message); await wait(10_000); }
  }
  loop();
}
