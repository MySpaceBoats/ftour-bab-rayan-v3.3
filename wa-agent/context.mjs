// Tampon de contexte en mémoire (jamais écrit sur disque ni loggé). Pur, sans I/O.
export const TAG = /(^|\s)(?:#mrjar|hey\s+jarvis)(?!\w)[,:]?/i; // identique à worker/wa-core.ts
export const hasTag = (text) => TAG.test(text);

const MAX_TEXTS = 30, MAX_CHARS = 1500, MAX_GROUPS = 20;

export function pushContext(buffers, group, text) {
  const buf = buffers.get(group) ?? [];
  buffers.delete(group); buffers.set(group, buf); // Map garde l'ordre d'insertion : le plus ancien groupe est en tête
  buf.push(String(text).slice(0, MAX_CHARS));
  if (buf.length > MAX_TEXTS) buf.shift();
  if (buffers.size > MAX_GROUPS) buffers.delete(buffers.keys().next().value);
}

export const takeContext = (buffers, group) => [...(buffers.get(group) ?? [])];

// ---- Anti-boucle : mémoire des envois de Jarvis (ids + textes normalisés), TTL + taille bornée ----
export const normText = (t) => String(t ?? '').trim().replace(/\s+/g, ' ');
// Seul un JID téléphone (@s.whatsapp.net) est accepté : un LID donnerait un `from` que le Worker ne sait pas autoriser (fail closed).
export const normalizeOwnJid = (id) => {
  const [user, server] = String(id ?? '').split('@');
  const n = user.split(':')[0];
  return n && server === 's.whatsapp.net' ? `${n}@s.whatsapp.net` : '';
};

// Ordre d'envoi : texte enregistré AVANT sock.sendMessage (l'upsert peut arriver avant que l'appel ne résolve), id APRÈS.
export async function sendRecorded({ send, sent }, m) {
  sent.recordText(m.text);
  const res = await send(m.group, { text: m.text });
  sent.recordId(res?.key?.id);
  return res;
}

export function createSentMemory({ ttlMs = 600_000, max = 200, now = Date.now } = {}) {
  const ids = new Map(), texts = new Map(); // Map garde l'ordre d'insertion : le plus ancien en tête
  const put = (map, k) => { if (!k) return; map.delete(k); map.set(k, now()); if (map.size > max) map.delete(map.keys().next().value); };
  const has = (map, k) => { const at = map.get(k); if (at === undefined) return false; if (now() - at > ttlMs) { map.delete(k); return false; } return true; };
  return {
    recordId: (id) => put(ids, id),
    recordText: (t) => put(texts, normText(t)),
    hasId: (id) => has(ids, id),
    hasText: (t) => has(texts, normText(t)),
  };
}

// Interlocuteur d'un chat individuel : JID téléphone du chat, ou remoteJidAlt pour un chat @lid ; '' pour tout autre chat.
const peerOf = (m) => {
  const chat = m?.key?.remoteJid ?? '';
  if (chat.endsWith('@s.whatsapp.net')) return normalizeOwnJid(chat);
  if (chat.endsWith('@lid')) return normalizeOwnJid(m.key.remoteJidAlt);
  return '';
};

// Groupes ET conversations individuelles (le Worker décide qui est autorisé). Décision pure pour un message entrant : ignore | buffer (contexte) | inbox (vers le Worker).
// Un message fromMe n'est accepté que s'il est tagué ET absent de la mémoire des envois de Jarvis (jamais d'auto-confirmation).
export function classifyMessage({ type, m, ownJid, sent }) {
  // Ne jamais sauter ce filtre : seuls les 'notify' sont des messages live ; 'append' = historique/synchro, rejouerait d'anciennes commandes (dont des fromMe).
  if (type !== 'notify') return { action: 'ignore' };
  const group = m?.key?.remoteJid ?? '';
  const id = m?.key?.id;
  if (!id) return { action: 'ignore' };
  const isGroup = group.endsWith('@g.us');
  // Interlocuteur d'un chat individuel : JID téléphone du chat, ou remoteJidAlt pour un chat @lid ; tout autre type de chat est ignoré.
  const peer = isGroup ? '' : peerOf(m);
  if (!isGroup && !peer) return { action: 'ignore' };
  const text = m.message?.conversation ?? m.message?.extendedTextMessage?.text;
  if (!text) return { action: 'ignore' };
  // Message cité : sans lui, « #mrjar » en réponse à un message ne veut rien dire.
  const q = m.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  const cited = q?.conversation ?? q?.extendedTextMessage?.text;
  const quoted = cited ? { quoted: String(cited).slice(0, MAX_CHARS - 100) } : {};
  if (m.key.fromMe) {
    if (!ownJid || sent.hasId(id) || sent.hasText(text)) return { action: 'ignore' };
    // Self-chat (conversation avec soi-même) : commande sans balise ; le Worker exige le tag, on le préfixe. `self` n'est posé que ici (jamais déduit du texte).
    if (!isGroup && peer === ownJid) {
      if (m.message?.extendedTextMessage?.contextInfo?.isForwarded === true) return { action: 'ignore' };
      return { action: 'inbox', payload: { id, group, from: ownJid, text: hasTag(text) ? text : `#mrjar ${text}`, self: true, ...quoted } };
    }
    if (!hasTag(text)) return { action: 'ignore' };
    return { action: 'inbox', payload: { id, group, from: ownJid, text, ...quoted } };
  }
  if (!isGroup) { // conversation privée : jamais de tampon de contexte, jamais d'envoi sans tag
    return hasTag(text) ? { action: 'inbox', payload: { id, group, from: peer, text, ...quoted } } : { action: 'ignore' };
  }
  const alt = String(m.key.participantAlt ?? '');
  const from = alt.endsWith('@s.whatsapp.net') ? alt : m.key.participant ?? '';
  if (!hasTag(text)) return { action: 'buffer', group, text };
  return { action: 'inbox', payload: { id, group, from, text, ...quoted } };
}

// Historique par défaut : entrée à envoyer au Worker sauf chat en opt-out (pré-filtre ; le Worker tranche). Jamais pour un envoi de Jarvis ni hors 'notify'.
export function historyEntry({ type, m, ownJid, sent, disabledChats }) {
  if (type !== 'notify') return null;
  const chat = m?.key?.remoteJid ?? '';
  const id = m?.key?.id;
  if (!id || disabledChats.has(chat)) return null;
  const text = m.message?.conversation ?? m.message?.extendedTextMessage?.text;
  if (!text) return null;
  const isGroup = chat.endsWith('@g.us');
  const peer = isGroup ? '' : peerOf(m);
  if (!isGroup && !peer) return null;
  let from;
  if (m.key.fromMe) {
    if (!ownJid || sent.hasId(id) || sent.hasText(text)) return null;
    from = ownJid;
  } else if (isGroup) {
    const alt = String(m.key.participantAlt ?? '');
    from = alt.endsWith('@s.whatsapp.net') ? alt : m.key.participant ?? '';
  } else from = peer;
  return { id, chat, from, name: String(m.pushName ?? '').slice(0, 80), text, ts: toMillis(m.messageTimestamp) ?? Date.now() };
}

// Notes vocales : mêmes règles que historyEntry (chat, opt-out, interlocuteur, anti-boucle fromMe), sans texte. Plafonds durée/poids : 180 s, 4 Mo.
export const AUDIO_MAX_SECONDS = 180, AUDIO_MAX_BYTES = 4_000_000;
const num = (v) => (typeof v?.toNumber === 'function' ? v.toNumber() : Number(v)); // fileLength peut être un Long
export function audioEntry({ type, m, ownJid, sent, disabledChats }) {
  if (type !== 'notify') return null;
  const a = m?.message?.audioMessage;
  const chat = m?.key?.remoteJid ?? '';
  const id = m?.key?.id;
  if (!a || !id || disabledChats.has(chat)) return null;
  const isGroup = chat.endsWith('@g.us');
  const peer = isGroup ? '' : peerOf(m);
  if (!isGroup && !peer) return null;
  const seconds = a.seconds == null ? undefined : num(a.seconds);
  if (seconds !== undefined && !(seconds <= AUDIO_MAX_SECONDS)) return null;
  if (a.fileLength != null && !(num(a.fileLength) <= AUDIO_MAX_BYTES)) return null;
  let from;
  if (m.key.fromMe) {
    if (!ownJid || sent.hasId(id)) return null;
    from = ownJid;
  } else if (isGroup) {
    const alt = String(m.key.participantAlt ?? '');
    from = alt.endsWith('@s.whatsapp.net') ? alt : m.key.participant ?? '';
  } else from = peer;
  return { id, chat, from, name: String(m.pushName ?? '').slice(0, 80), ts: toMillis(m.messageTimestamp) ?? Date.now(), fromMe: !!m.key.fromMe, seconds, ...(a.contextInfo?.isForwarded === true ? { forwarded: true } : {}) };
}

// Fichiers (documents et images) : mêmes règles que audioEntry ; plafond 10 Mo. Le Worker décide du rangement (membre, légende en groupe).
export const FILE_MAX_BYTES = 10_000_000;
export function fileEntry({ type, m, ownJid, sent, disabledChats }) {
  if (type !== 'notify') return null;
  const msg = m?.message?.documentWithCaptionMessage?.message ?? m?.message;
  const d = msg?.documentMessage, im = msg?.imageMessage, a = d ?? im;
  const chat = m?.key?.remoteJid ?? '';
  const id = m?.key?.id;
  if (!a || !id || disabledChats.has(chat)) return null;
  const isGroup = chat.endsWith('@g.us');
  const peer = isGroup ? '' : peerOf(m);
  if (!isGroup && !peer) return null;
  if (a.fileLength != null && !(num(a.fileLength) <= FILE_MAX_BYTES)) return null;
  let from;
  if (m.key.fromMe) {
    if (!ownJid || sent.hasId(id)) return null;
    from = ownJid;
  } else if (isGroup) {
    const alt = String(m.key.participantAlt ?? '');
    from = alt.endsWith('@s.whatsapp.net') ? alt : m.key.participant ?? '';
  } else from = peer;
  const mime = String(a.mimetype ?? 'application/octet-stream').slice(0, 100);
  const filename = String(d?.fileName ?? `image-${id.slice(0, 8)}.${mime.split('/')[1]?.split(';')[0] || 'jpg'}`).slice(0, 100);
  return { id, chat, from, name: String(m.pushName ?? '').slice(0, 80), ts: toMillis(m.messageTimestamp) ?? Date.now(), fromMe: !!m.key.fromMe, filename, mime, caption: String(a.caption ?? '').slice(0, 500) };
}

// messageTimestamp Baileys (secondes : number, string ou Long) -> ms ; null si absent/invalide.
export function toMillis(t) {
  const secs = typeof t?.toNumber === 'function' ? t.toNumber() : Number(t);
  return Number.isFinite(secs) && secs > 0 ? secs * 1000 : null;
}

// Récupération du passé (messaging-history.set) : mêmes règles que historyEntry, avec l'horodatage ORIGINAL (jamais « maintenant »).
// Les messages fromMe passés sont ignorés : la mémoire des envois de Jarvis (10 min) ne couvre pas le passé, impossible de distinguer une réponse de Jarvis.
export function historySyncEntries({ messages, ownJid, sent, disabledChats }) {
  const out = [];
  for (const m of messages ?? []) {
    if (!m?.key || m.key.fromMe || toMillis(m.messageTimestamp) === null) continue;
    const e = historyEntry({ type: 'notify', m, ownJid, sent, disabledChats });
    if (e) out.push(e);
  }
  return out;
}

// Contacts/groupes Baileys -> {jid, name, phone, kind} pour l'annuaire du Worker. Ignore status@broadcast et les entrées sans jid.
const digits = (s) => String(s ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
export function contactEntries(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    const jid = typeof c?.id === 'string' ? c.id : '';
    if (!jid || jid === 'status@broadcast') continue;
    const group = jid.endsWith('@g.us');
    const name = String((group ? c.subject || c.name : c.name || c.verifiedName || c.notify) ?? '').slice(0, 120);
    const phone = group ? '' : digits(jid.endsWith('@s.whatsapp.net') ? jid : c.phoneNumber);
    const weak = !group && !c.name && !c.verifiedName && !!c.notify; // pushName seul : le Worker le marque « ~ » (jamais prioritaire)
    out.push({ jid, name, phone, kind: group ? 'group' : 'contact', ...(weak ? { weak: true } : {}) });
  }
  return out;
}

// Groupes Baileys (groupFetchAllParticipating) -> groupe + participants (numéro et/ou @lid, sans nom : le nom vient des messages ou du carnet).
export function groupContacts(groups) {
  const out = [];
  for (const g of Object.values(groups ?? {})) {
    if (typeof g?.id !== 'string') continue;
    out.push({ id: g.id, subject: g.subject || g.name || '' });
    for (const p of Array.isArray(g.participants) ? g.participants : []) {
      const ids = [p?.id, p?.phoneNumber, p?.lid].filter((j) => typeof j === 'string' && /@(s\.whatsapp\.net|lid)$/.test(j)).map((j) => j.replace(/:\d+@/, '@'));
      const pn = ids.find((j) => j.endsWith('@s.whatsapp.net'));
      for (const id of new Set(ids)) out.push({ id, ...(pn ? { phoneNumber: pn } : {}) });
    }
  }
  return out;
}

// Conversations déjà ouvertes (chats.upsert / messaging-history.set) : le nom d'une discussion privée peut être un pushName, donc faible (« ~ »).
export function chatContacts(chats) {
  const out = [];
  for (const c of Array.isArray(chats) ? chats : []) {
    const id = typeof c?.id === 'string' ? c.id.replace(/:\d+@/, '@') : '';
    const name = String(c?.name ?? c?.displayName ?? '').trim();
    if (!/@(s\.whatsapp\.net|lid|g\.us)$/.test(id)) continue;
    out.push(id.endsWith('@g.us') ? { id, subject: name } : { id, notify: name, ...(c.pnJid ? { phoneNumber: c.pnJid } : {}) });
  }
  return out;
}

// Expéditeur d'un message reçu (groupe ou privé) -> entrées pour contactEntries : un contact vu seulement en groupe entre dans l'annuaire (sous son jid @lid ET son numéro).
export function senderContacts(m) {
  const name = String(m?.pushName ?? '').trim();
  if (!name || m?.key?.fromMe) return [];
  const chat = m.key?.remoteJid ?? '';
  const ids = chat.endsWith('@g.us') ? [m.key.participant, m.key.participantAlt] : [chat, m.key.remoteJidAlt];
  const jids = [...new Set(ids.filter((j) => typeof j === 'string' && /@(s\.whatsapp\.net|lid)$/.test(j)).map((j) => j.replace(/:\d+@/, '@')))];
  const pn = jids.find((j) => j.endsWith('@s.whatsapp.net'));
  return jids.map((id) => ({ id, notify: name, ...(pn ? { phoneNumber: pn } : {}) }));
}
