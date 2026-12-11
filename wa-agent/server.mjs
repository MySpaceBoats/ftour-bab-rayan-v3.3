// Agent WhatsApp (Baileys, protocole WhatsApp Web non officiel) tournant dans un Cloudflare Container.
// ponytail: un seul numéro, un seul groupe ; test manuel uniquement (connexion WhatsApp réelle).
// Parle au Worker via /api/wa-agent/* (Bearer SECRET). La session (fichiers d'auth) est restaurée depuis le Worker au démarrage
// et renvoyée (PUT /session) quand elle change : le disque du conteneur est éphémère.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import makeWASocket, { Browsers, DisconnectReason, fetchLatestBaileysVersion, jidNormalizedUser, useMultiFileAuthState } from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';

const { API, SECRET } = process.env;
const AUTH = '/tmp/wa-auth';
const logger = pino({ level: 'warn' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

let sock = null, pushTimer = null, lastHash = '';
let state = { status: 'starting', qr: null, phone: null, groups: undefined };
let loggedOut = false;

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

// ---- Session ----
async function restoreAuth() {
  rmSync(AUTH, { recursive: true, force: true });
  mkdirSync(AUTH, { recursive: true });
  const { session } = await call('/session', 'GET');
  const files = session ? JSON.parse(session) : {};
  for (const [name, content] of Object.entries(files)) if (/^[\w.@:-]+$/.test(name)) writeFileSync(join(AUTH, name), content);
}
// Pousse la session si le contenu des fichiers a changé (les clés Signal changent sans événement creds.update).
async function pushAuth() {
  if (loggedOut) return;
  const files = Object.fromEntries(readdirSync(AUTH).sort().map((n) => [n, readFileSync(join(AUTH, n), 'utf8')]));
  const session = JSON.stringify(files), hash = createHash('sha256').update(session).digest('hex');
  if (hash === lastHash) return;
  try { await call('/session', 'PUT', { session }); lastHash = hash; } catch (e) { console.error('sauvegarde session :', e.message); }
}
const schedulePush = () => { clearTimeout(pushTimer); pushTimer = setTimeout(pushAuth, 5_000); };
setInterval(pushAuth, 30_000);

// ---- Connexion ----
async function connect() {
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH);
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({ version, auth, logger, browser: Browsers.macOS('Chrome'), markOnlineOnConnect: false, syncFullHistory: false });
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
      if (code === DisconnectReason.loggedOut) {
        loggedOut = true;
        await pushState({ status: 'logged_out', qr: null, phone: null });
        log('déconnecté depuis le téléphone : arrêt (re-jumelage via reset admin)');
        process.exit(0);
      }
      await pushState({ status: 'reconnecting', qr: null });
      setTimeout(() => connect().catch((e) => console.error('reconnexion :', e.message)), 3000);
    }
  });
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      const group = m.key?.remoteJid ?? '';
      if (!group.endsWith('@g.us') || m.key.fromMe || !m.key.id) continue;
      const text = m.message?.conversation ?? m.message?.extendedTextMessage?.text;
      if (!text) continue;
      const alt = String(m.key.participantAlt ?? '');
      const from = alt.endsWith('@s.whatsapp.net') ? alt : m.key.participant ?? '';
      try { await call('/inbox', 'POST', { id: m.key.id, group, from, text }); } catch (e) { console.error('inbox :', e.message); }
    }
  });
}

// ---- Envoi : file du Worker, toutes les 5 s ----
async function loop() {
  for (;;) {
    await wait(5_000);
    if (loggedOut || state.status !== 'connected') continue;
    try {
      const { messages } = await call('/claim', 'POST', {});
      for (const m of messages ?? []) {
        await sock.sendPresenceUpdate('composing', m.group).catch(() => {});
        await wait(m.typingMs);
        await sock.sendPresenceUpdate('paused', m.group).catch(() => {});
        try {
          await sock.sendMessage(m.group, { text: m.text });
          await call('/sent', 'POST', { id: m.id, ok: true });
        } catch (e) {
          const forbidden = e?.output?.statusCode === 403 || /\b403\b/.test(String(e?.message));
          console.error('envoi', m.id, ':', String(e?.message).slice(0, 100));
          await call('/sent', 'POST', { id: m.id, ok: false, error: String(e?.message).slice(0, 300), ...(forbidden && { forbidden: true }) }).catch(() => {});
          if (forbidden) break; // le Worker met l'envoi en pause
        }
      }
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
    try { await restoreAuth(); await connect(); break; } catch (e) { console.error('démarrage :', e.message); await wait(10_000); }
  }
  loop();
}
