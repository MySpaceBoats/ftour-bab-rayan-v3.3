// Boîtes mail MakerHost (StackMail) pour Jarvis : IMAP (lecture, classement) + SMTP (envoi). Tourne dans le conteneur, appelé par le Worker.
// Liste fermée = clés du secret MAIL_PASSWORDS (JSON {"adresse":"mot de passe"}) ; les @brighterminds.fr sont exclues quoi qu'il arrive.
// Jamais de suppression : le seul « retrait » est un déplacement vers un dossier (corbeille). Les mots de passe ne sortent jamais d'ici.
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';

export const IMAP = { host: 'imap.stackmail.com', port: 993 }, SMTP = { host: 'smtp.stackmail.com', port: 465 };
const EXCLUDED = /@brighterminds\.fr$/i, ADDR = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/, FOLDER = /^[^\u0000-\u001f]{1,80}$/;
const SIGN = "\n\n— Mr. Jar, l'assistant personnel de Reda";
const MAX_TEXT = 6000;

// Deux formes du secret : JSON {"adresse":"mot de passe"} (liste fermée) ou simple mot de passe commun (toute adresse sauf brighterminds.fr).
export function loadBoxes(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return new Map();
  if (!t.startsWith('{')) return { size: 1, common: true, has: (a) => ADDR.test(a) && !EXCLUDED.test(a), get: () => t, keys: () => [] };
  let o; try { o = JSON.parse(t); } catch { return new Map(); }
  return new Map(Object.entries(o && typeof o === 'object' ? o : {})
    .filter(([a, p]) => ADDR.test(a) && !EXCLUDED.test(a) && typeof p === 'string' && p)
    .map(([a, p]) => [a.toLowerCase(), p]));
}

// Anti-blocage : une boîte dont la connexion a échoué n'est pas réessayée pendant 10 min (des échecs répétés font bloquer l'IP par StackMail).
const failedAt = new Map(), COOLDOWN = 10 * 60_000;
const authFailed = (e) => e?.authenticationFailed || /auth|credential|login|password/i.test(String(e?.response ?? e?.message ?? ''));

const fail = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
function pick(boxes, b) {
  const k = String(b?.box ?? '').trim().toLowerCase();
  if (!boxes.has(k)) fail('boîte inconnue ou exclue : ' + k.replace(/[\r\n]/g, ' ').slice(0, 80));
  if (Date.now() - (failedAt.get(k) ?? 0) < COOLDOWN) fail('connexion refusée récemment pour cette boîte : vérifie le mot de passe, nouvel essai dans 10 min');
  return { addr: k, pass: boxes.get(k) };
}
const folder = (v) => { const f = v === undefined || v === '' ? 'INBOX' : v; if (typeof f !== 'string' || !FOLDER.test(f)) fail('dossier invalide'); return f; };
const uid = (v) => { if (!Number.isInteger(v) || v < 1) fail('uid invalide (entier ≥ 1, voir mail_list)'); return v; };

async function withImap({ addr, pass }, fn) {
  const c = new ImapFlow({ ...IMAP, secure: true, auth: { user: addr, pass }, logger: false, socketTimeout: 30_000, greetingTimeout: 15_000, connectionTimeout: 15_000 });
  c.on('error', () => {}); // l'erreur remonte par la promesse
  try { await c.connect(); } catch (e) { if (authFailed(e)) failedAt.set(addr, Date.now()); throw e; }
  try { return await fn(c); } finally { await c.logout().catch(() => {}); }
}

const line = (m) => ({ uid: m.uid, date: m.envelope?.date, from: (m.envelope?.from ?? []).map((x) => x.address).join(', '), subject: String(m.envelope?.subject ?? '').slice(0, 150), seen: !!m.flags?.has('\\Seen') });

export const OPS = {
  boxes: async (boxes) => (boxes.common ? { boxes: 'mot de passe commun : toute adresse des domaines MakerHost, sauf @brighterminds.fr' } : { boxes: [...boxes.keys()] }),
  async folders(boxes, b) {
    return withImap(pick(boxes, b), async (c) => ({ folders: (await c.list()).map((f) => f.path) }));
  },
  async list(boxes, b) {
    const f = folder(b.folder), n = Math.max(1, Math.min(Number(b.limit) || 15, 50));
    return withImap(pick(boxes, b), async (c) => {
      const lock = await c.getMailboxLock(f, { readOnly: true });
      try {
        const found = await c.search(b.unseen === true ? { seen: false } : { all: true }, { uid: true });
        const ids = (found || []).slice(-n);
        const out = [];
        if (ids.length) for await (const m of c.fetch(ids, { envelope: true, flags: true, uid: true }, { uid: true })) out.push(line(m));
        return { folder: f, messages: out.sort((x, y) => y.uid - x.uid) };
      } finally { lock.release(); }
    });
  },
  async read(boxes, b) {
    const f = folder(b.folder), id = uid(b.uid);
    return withImap(pick(boxes, b), async (c) => {
      const lock = await c.getMailboxLock(f, { readOnly: true }); // lecture seule : le message n'est pas marqué lu
      try {
        const m = await c.fetchOne(id, { source: true, envelope: true }, { uid: true });
        if (!m?.source) fail('message introuvable');
        const p = await simpleParser(m.source.length > 2_000_000 ? m.source.subarray(0, 2_000_000) : m.source);
        const text = (p.text || '').trim();
        return { uid: id, from: p.from?.text, to: p.to?.text, date: p.date, subject: p.subject, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, attachments: (p.attachments ?? []).map((a) => `${a.filename ?? 'sans nom'} (${a.size} o)`) };
      } finally { lock.release(); }
    });
  },
  async move(boxes, b) {
    const f = folder(b.folder), to = folder(b.to), id = uid(b.uid);
    if (f === to) fail('dossier source et cible identiques');
    return withImap(pick(boxes, b), async (c) => {
      const lock = await c.getMailboxLock(f);
      try {
        if (!(await c.list()).some((x) => x.path === to)) fail('dossier cible inexistant (voir mail_folders)');
        const r = await c.messageMove(id, to, { uid: true });
        if (!r) fail('déplacement refusé');
        return { moved: id, to };
      } finally { lock.release(); }
    });
  },
  async send(boxes, b) {
    const { addr, pass } = pick(boxes, b);
    const to = String(b.to ?? '').trim();
    if (!ADDR.test(to) || to.length > 200) fail('destinataire : une seule adresse valide');
    if (typeof b.subject !== 'string' || !b.subject.trim() || b.subject.length > 150 || /[\u0000-\u001f]/.test(b.subject)) fail('objet : 1 à 150 caractères, sans retour à la ligne');
    if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 5000) fail('texte : 1 à 5000 caractères');
    const tr = nodemailer.createTransport({ ...SMTP, secure: true, auth: { user: addr, pass }, connectionTimeout: 15_000, socketTimeout: 30_000 });
    let r; try { r = await tr.sendMail({ from: addr, to, subject: b.subject.trim(), text: b.text + SIGN }); } catch (e) { if (authFailed(e) || e?.responseCode === 535) failedAt.set(addr, Date.now()); throw e; }
    return { sent: true, id: r.messageId, to };
  },
};

/** Route HTTP /mail/<op> (POST JSON). Renvoie [status, objet]. Aucun mot de passe ni contenu de message dans les logs. */
export async function handleMail(op, body, boxes, ops = OPS) {
  if (!Object.prototype.hasOwnProperty.call(ops, op)) return [404, { error: 'opération inconnue' }];
  if (!boxes.size) return [503, { error: 'aucune boîte configurée (secret MAIL_PASSWORDS absent ou vide)' }];
  try { return [200, await ops[op](boxes, body && typeof body === 'object' ? body : {})]; }
  catch (e) {
    const m = String(e?.message ?? 'erreur').replace(/pass(word)?[^,;]*/gi, '…').slice(0, 200);
    console.error('mail', op, e?.status ?? 502, m);
    return [e?.status ?? 502, { error: m }];
  }
}
