import test from 'node:test';
import assert from 'node:assert/strict';
import { hasTag, pushContext, takeContext, contactEntries, senderContacts, groupContacts, chatContacts } from './context.mjs';

test('35 untagged then tagged: last 30 untagged, without the tagged one', () => {
  const b = new Map();
  for (let i = 1; i <= 35; i++) pushContext(b, 'g', `m${i}`);
  const ctx = takeContext(b, 'g');
  assert.deepEqual(ctx, Array.from({ length: 30 }, (_, i) => `m${i + 6}`));
  assert.ok(!ctx.includes('#mrjar go'));
});
test('groups are isolated', () => {
  const b = new Map();
  pushContext(b, 'a', 'x'); pushContext(b, 'b', 'y');
  assert.deepEqual(takeContext(b, 'a'), ['x']);
  assert.deepEqual(takeContext(b, 'b'), ['y']);
  assert.deepEqual(takeContext(b, 'none'), []);
});
test('2000-char text truncated to 1500', () => {
  const b = new Map();
  pushContext(b, 'g', 'x'.repeat(2000));
  assert.equal(takeContext(b, 'g')[0].length, 1500);
});
test('takeContext returns a copy', () => {
  const b = new Map();
  pushContext(b, 'g', 'x');
  takeContext(b, 'g').push('evil');
  assert.deepEqual(takeContext(b, 'g'), ['x']);
});
test('21st group evicts the oldest', () => {
  const b = new Map();
  for (let i = 1; i <= 21; i++) pushContext(b, `g${i}`, 't');
  assert.equal(b.size, 20);
  assert.deepEqual(takeContext(b, 'g1'), []);
  assert.deepEqual(takeContext(b, 'g21'), ['t']);
});
test('hasTag', () => {
  for (const t of ['#MrJar', '  #mrjar ok', 'salut\n#mrjar x']) assert.ok(hasTag(t), t);
  for (const t of ['#mrjarvis', 'x#mrjar', 'mrjar']) assert.ok(!hasTag(t), t);
});

// ---- classifyMessage / mémoire d'envois (anti-boucle fromMe) ----
import { classifyMessage, createSentMemory, normalizeOwnJid, sendRecorded } from './context.mjs';

const OWN = '212600000000@s.whatsapp.net';
const G = '120363@g.us';
const msg = (o = {}) => ({ key: { remoteJid: G, id: 'A1', fromMe: false, participant: '212611111111@s.whatsapp.net', ...o.key }, message: { conversation: o.text ?? 'bonjour' } });

test('normalizeOwnJid strips :device', () => {
  assert.equal(normalizeOwnJid('212600000000:12@s.whatsapp.net'), OWN);
  assert.equal(normalizeOwnJid('212600000000@s.whatsapp.net'), OWN);
  assert.equal(normalizeOwnJid(undefined), '');
  assert.equal(normalizeOwnJid('99999@lid'), ''); // LID : fail closed
  assert.equal(normalizeOwnJid('99999:3@lid'), '');
});
test('fromMe + tag + not sent by Jarvis -> inbox with from=ownJid', () => {
  const r = classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: '#mrjar oui 3' }), ownJid: OWN, sent: createSentMemory() });
  assert.deepEqual(r, { action: 'inbox', payload: { id: 'A1', group: G, from: OWN, text: '#mrjar oui 3' } });
});
test('fromMe without tag -> ignored (no buffer)', () => {
  assert.deepEqual(classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: 'salut' }), ownJid: OWN, sent: createSentMemory() }), { action: 'ignore' });
});
test('fromMe with id in sent -> ignored', () => {
  const sent = createSentMemory(); sent.recordId('A1');
  assert.deepEqual(classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: '#mrjar oui 3' }), ownJid: OWN, sent }), { action: 'ignore' });
});
test('fromMe with text in sent (normalized) -> ignored, incl. proposal announcement', () => {
  const sent = createSentMemory();
  const ann = 'Proposition #3 : ajouter X — répondez « #mrjar oui 3 » ou « #mrjar non 3 » dans 10 minutes.';
  sent.recordText(ann);
  const r = classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true, id: 'ZZ' }, text: `  Proposition #3 : ajouter X —   répondez « #mrjar oui 3 » ou « #mrjar non 3 » dans 10 minutes.\n` }), ownJid: OWN, sent });
  assert.deepEqual(r, { action: 'ignore' });
});
test('non-fromMe unchanged: tagged -> inbox with participant', () => {
  const r = classifyMessage({ type: 'notify', m: msg({ text: '#mrjar go' }), ownJid: OWN, sent: createSentMemory() });
  assert.deepEqual(r, { action: 'inbox', payload: { id: 'A1', group: G, from: '212611111111@s.whatsapp.net', text: '#mrjar go' } });
});
test('non-fromMe unchanged: participantAlt preferred, untagged -> buffer', () => {
  const m = msg({ key: { participantAlt: '212622222222@s.whatsapp.net' }, text: 'hello' });
  assert.deepEqual(classifyMessage({ type: 'notify', m, ownJid: OWN, sent: createSentMemory() }), { action: 'buffer', group: G, text: 'hello' });
  const t = msg({ key: { participantAlt: '212622222222@s.whatsapp.net' }, text: '#mrjar x' });
  assert.equal(classifyMessage({ type: 'notify', m: t, ownJid: OWN, sent: createSentMemory() }).payload.from, '212622222222@s.whatsapp.net');
});
test('non-fromMe is not blocked by sent memory', () => {
  const sent = createSentMemory(); sent.recordText('#mrjar go'); sent.recordId('A1');
  assert.equal(classifyMessage({ type: 'notify', m: msg({ text: '#mrjar go' }), ownJid: OWN, sent }).action, 'inbox');
});
const DM = '212633333333@s.whatsapp.net';
const dm = (o = {}) => msg({ ...o, key: { remoteJid: DM, participant: undefined, ...o.key } });
test('DM non-fromMe tagged -> inbox, from=interlocutor, group=DM jid', () => {
  const r = classifyMessage({ type: 'notify', m: dm({ text: '#mrjar go' }), ownJid: OWN, sent: createSentMemory() });
  assert.deepEqual(r, { action: 'inbox', payload: { id: 'A1', group: DM, from: DM, text: '#mrjar go' } });
});
test('DM fromMe tagged -> inbox, from=ownJid, group=DM jid', () => {
  const r = classifyMessage({ type: 'notify', m: dm({ key: { fromMe: true }, text: '#mrjar oui 3' }), ownJid: OWN, sent: createSentMemory() });
  assert.deepEqual(r, { action: 'inbox', payload: { id: 'A1', group: DM, from: OWN, text: '#mrjar oui 3' } });
});
test('DM untagged -> ignore (never buffered, never sent), fromMe or not', () => {
  assert.deepEqual(classifyMessage({ type: 'notify', m: dm({ text: 'salut' }), ownJid: OWN, sent: createSentMemory() }), { action: 'ignore' });
  assert.deepEqual(classifyMessage({ type: 'notify', m: dm({ key: { fromMe: true }, text: 'salut' }), ownJid: OWN, sent: createSentMemory() }), { action: 'ignore' });
});
test('DM anti-loop: echo of a send to a DM (id or text) ignored; ownJid empty ignored', () => {
  const sent = createSentMemory(); sent.recordId('A1');
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { fromMe: true }, text: '#mrjar x' }), ownJid: OWN, sent }).action, 'ignore');
  const s2 = createSentMemory(); s2.recordText('#mrjar x');
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { fromMe: true, id: 'B' }, text: '#mrjar x' }), ownJid: OWN, sent: s2 }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { fromMe: true }, text: '#mrjar x' }), ownJid: '', sent: createSentMemory() }).action, 'ignore');
});
test('@lid chat: uses remoteJidAlt phone as from, group stays the lid chat; no alt -> ignore', () => {
  const lid = '99999@lid';
  const withAlt = dm({ key: { remoteJid: lid, remoteJidAlt: DM }, text: '#mrjar go' });
  assert.deepEqual(classifyMessage({ type: 'notify', m: withAlt, ownJid: OWN, sent: createSentMemory() }), { action: 'inbox', payload: { id: 'A1', group: lid, from: DM, text: '#mrjar go' } });
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: lid }, text: '#mrjar go' }), ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: lid, remoteJidAlt: 'x@lid' }, text: '#mrjar go' }), ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
});
test('other chat types ignored (status, newsletter, broadcast)', () => {
  for (const remoteJid of ['status@broadcast', '123@newsletter', '123@broadcast'])
    for (const fromMe of [false, true])
      assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { remoteJid, fromMe }, text: '#mrjar go' }), ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
});
test('missing text or id -> ignored', () => {
  assert.equal(classifyMessage({ type: 'notify', m: { key: { remoteJid: G, id: 'A', fromMe: true }, message: {} }, ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'notify', m: msg({ key: { id: undefined, fromMe: true }, text: '#mrjar a' }), ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
});
test('fromMe tagged but ownJid unknown -> ignored (fail closed)', () => {
  assert.equal(classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: '#mrjar oui 3' }), ownJid: '', sent: createSentMemory() }).action, 'ignore');
});
test('sent memory TTL expires', () => {
  let t = 0; const sent = createSentMemory({ now: () => t, ttlMs: 600_000 });
  sent.recordId('I'); sent.recordText('  a   b ');
  assert.ok(sent.hasId('I')); assert.ok(sent.hasText('a b'));
  t = 600_001;
  assert.ok(!sent.hasId('I')); assert.ok(!sent.hasText('a b'));
});
test('sent memory bounded, evicts oldest', () => {
  const sent = createSentMemory({ max: 3 });
  for (const i of [1, 2, 3, 4]) sent.recordId(`i${i}`);
  assert.ok(!sent.hasId('i1')); assert.ok(sent.hasId('i4'));
  for (const i of [1, 2, 3, 4]) sent.recordText(`t${i}`);
  assert.ok(!sent.hasText('t1')); assert.ok(sent.hasText('t4'));
});

test('type !== notify -> ignored for every message (fromMe append, non-fromMe append)', () => {
  const sent = createSentMemory();
  assert.equal(classifyMessage({ type: 'append', m: msg({ key: { fromMe: true }, text: '#mrjar oui 3' }), ownJid: OWN, sent }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'append', m: msg({ text: '#mrjar go' }), ownJid: OWN, sent }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'append', m: msg({ text: 'hello' }), ownJid: OWN, sent }).action, 'ignore');
  assert.equal(classifyMessage({ type: undefined, m: msg({ text: '#mrjar go' }), ownJid: OWN, sent }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'notify', m: msg({ text: '#mrjar go' }), ownJid: OWN, sent }).action, 'inbox');
});
test('sendRecorded: text recorded BEFORE send, id AFTER', async () => {
  const sent = createSentMemory(); const seen = [];
  const res = await sendRecorded({ send: async (g, c) => { seen.push([g, c.text, sent.hasText(c.text), sent.hasId('W1')]); return { key: { id: 'W1' } }; }, sent }, { group: G, text: ' a  b ' });
  assert.deepEqual(seen, [[G, ' a  b ', true, false]]);
  assert.ok(sent.hasId('W1')); assert.equal(res.key.id, 'W1');
});
test('sendRecorded: failed send keeps pre-recorded text, rethrows, no id', async () => {
  const sent = createSentMemory();
  await assert.rejects(sendRecorded({ send: async () => { throw new Error('x'); }, sent }, { group: G, text: 'zz' }));
  assert.ok(sent.hasText('zz'));
});

// ---- mot d'appel « hey jarvis » ----
test('hey jarvis call phrase: hasTag', () => {
  assert.equal(hasTag('hey jarvis go'), true);
  assert.equal(hasTag('they jarvis'), false);
});
test('hey jarvis: group -> inbox; fromMe outside memory -> inbox, in sent -> ignore; untagged -> buffer', () => {
  assert.equal(classifyMessage({ type: 'notify', m: msg({ text: 'hey jarvis go' }), ownJid: OWN, sent: createSentMemory() }).action, 'inbox');
  assert.equal(classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: 'hey jarvis oui' }), ownJid: OWN, sent: createSentMemory() }).action, 'inbox');
  const sent = createSentMemory(); sent.recordText('hey jarvis oui');
  assert.equal(classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: 'hey jarvis oui' }), ownJid: OWN, sent }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'notify', m: msg({ text: 'salut' }), ownJid: OWN, sent: createSentMemory() }).action, 'buffer');
});

// ---- historyEntry : messages des conversations non désactivées ----
import { historyEntry } from './context.mjs';

const HC = new Set();
const he = (o = {}) => historyEntry({ type: 'notify', m: o.m ?? msg(o), ownJid: OWN, sent: o.sent ?? createSentMemory(), disabledChats: o.hc ?? HC });
test('historyEntry: chat disabled -> null; other disabled chat or empty pre-filter -> entry', () => {
  assert.equal(he({ hc: new Set([G]) }), null);
  assert.equal(he({ hc: new Set(['other@g.us']) }).chat, G);
  assert.equal(he({ hc: new Set() }).chat, G);
});
test('historyEntry: non-disabled group, untagged and tagged -> entry, from = participantAlt', () => {
  const key = { participantAlt: '212622222222@s.whatsapp.net', participant: '99@lid' };
  assert.deepEqual(he({ key, text: 'salut' }), { id: 'A1', chat: G, from: '212622222222@s.whatsapp.net', name: '', text: 'salut', ts: he({ key, text: 'salut' }).ts });
  assert.equal(he({ key, text: '#mrjar go' }).text, '#mrjar go');
  assert.equal(he({ key: { participant: '99@lid' }, text: 'x' }).from, '99@lid');
});
test('historyEntry: fromMe outside sent -> from = ownJid; in sent (id or text) -> null', () => {
  assert.equal(he({ key: { fromMe: true }, text: 'moi' }).from, OWN);
  const s1 = createSentMemory(); s1.recordId('A1');
  assert.equal(he({ key: { fromMe: true }, text: 'moi', sent: s1 }), null);
  const s2 = createSentMemory(); s2.recordText('moi');
  assert.equal(he({ key: { fromMe: true }, text: 'moi', sent: s2 }), null);
});
test('historyEntry: type append, no id, no text -> null', () => {
  assert.equal(historyEntry({ type: 'append', m: msg(), ownJid: OWN, sent: createSentMemory(), disabledChats: HC }), null);
  assert.equal(he({ key: { id: undefined } }), null);
  assert.equal(he({ m: { key: { remoteJid: G, id: 'A1' }, message: { imageMessage: {} } } }), null);
});
test('historyEntry: private @lid with remoteJidAlt -> chat is the @lid jid; without -> null', () => {
  const LID = '555@lid';
  const hc = new Set(['other@lid']);
  const r = he({ hc, key: { remoteJid: LID, remoteJidAlt: '212633333333@s.whatsapp.net' }, text: 'yo' });
  assert.equal(r.chat, LID); assert.equal(r.from, '212633333333@s.whatsapp.net');
  assert.equal(he({ hc, key: { remoteJid: LID }, text: 'yo' }), null);
});
test('historyEntry: ts from seconds, name capped at 80', () => {
  assert.equal(he({ m: { ...msg(), messageTimestamp: 1_800_000_000 } }).ts, 1_800_000_000_000);
  assert.equal(he({ m: { ...msg(), pushName: 'n'.repeat(200) } }).name.length, 80);
});

// ---- historySyncEntries : récupération du passé (messaging-history.set) ----
import { historySyncEntries, toMillis } from './context.mjs';
const hs = (messages, o = {}) => historySyncEntries({ messages, ownJid: OWN, sent: o.sent ?? createSentMemory(), disabledChats: o.hc ?? HC });
const old = (o = {}) => ({ ...msg(o), messageTimestamp: o.ts ?? 1_700_000_000 });
test('toMillis: number, Long-like, string, invalid', () => {
  assert.equal(toMillis(1_700_000_000), 1_700_000_000_000);
  assert.equal(toMillis({ toNumber: () => 1_700_000_000 }), 1_700_000_000_000);
  assert.equal(toMillis('1700000000'), 1_700_000_000_000);
  for (const v of [undefined, null, 0, -5, 'x', NaN]) assert.equal(toMillis(v), null);
});
test('historySyncEntries: keeps original ts and wa id', () => {
  const r = hs([old({ key: { id: 'OLD1' } })]);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 'OLD1'); assert.equal(r[0].ts, 1_700_000_000_000); assert.equal(r[0].chat, G);
});
test('historySyncEntries: no timestamp -> skipped (never stamped "now")', () => {
  assert.deepEqual(hs([msg()]), []);
});
test('historySyncEntries: skips non-text, disabled chats, groups-less/lid-less, no id', () => {
  const hc = new Set([G]);
  assert.deepEqual(hs([old()], { hc }), []);
  assert.deepEqual(hs([{ ...old(), message: { imageMessage: {} } }]), []);
  assert.deepEqual(hs([old({ key: { remoteJid: '555@lid' } })]), []);
  assert.deepEqual(hs([old({ key: { id: undefined } })]), []);
  assert.deepEqual(hs([null, undefined, {}]), []);
});
test('historySyncEntries: fromMe past messages are skipped (cannot tell Jarvis sends apart)', () => {
  assert.deepEqual(hs([old({ key: { fromMe: true } })]), []);
});
test('historySyncEntries: private chat and others kept, order preserved', () => {
  const dm = old({ key: { remoteJid: '212622222222@s.whatsapp.net', id: 'D1' } });
  const r = hs([old({ key: { id: 'A' } }), dm, old({ key: { id: 'B' } })]);
  assert.deepEqual(r.map((e) => e.id), ['A', 'D1', 'B']);
  assert.equal(r[1].from, '212622222222@s.whatsapp.net');
});

// ---- audioEntry (notes vocales) ----
import { audioEntry } from './context.mjs';
const au = (o = {}, a = {}) => audioEntry({
  type: a.type ?? 'notify', ownJid: OWN, sent: a.sent ?? createSentMemory(), disabledChats: a.hc ?? HC,
  m: { ...msg(o), messageTimestamp: 1_700_000_000, pushName: 'Sara', message: { audioMessage: { seconds: 12, fileLength: 50_000, ptt: true, ...o.audio } } },
});
test('audioEntry: valid voice note in group', () => {
  assert.deepEqual(au(), { id: 'A1', chat: G, from: '212611111111@s.whatsapp.net', name: 'Sara', ts: 1_700_000_000_000, fromMe: false, seconds: 12 });
});
test('audioEntry: private chat uses peer; fromMe uses ownJid', () => {
  const dm = au({ key: { remoteJid: '212622222222@s.whatsapp.net' } });
  assert.equal(dm.from, '212622222222@s.whatsapp.net');
  const me = au({ key: { fromMe: true } });
  assert.equal(me.from, OWN); assert.equal(me.fromMe, true);
});
test('audioEntry: append / opt-out / no id -> null', () => {
  assert.equal(au({}, { type: 'append' }), null);
  assert.equal(au({}, { hc: new Set([G]) }), null);
  assert.equal(au({ key: { id: undefined } }), null);
  assert.equal(au({ key: { remoteJid: '555@lid' } }), null);
});
test('audioEntry: too long or too heavy -> null; boundaries ok', () => {
  assert.equal(au({ audio: { seconds: 181 } }), null);
  assert.equal(au({ audio: { fileLength: 4_000_001 } }), null);
  assert.ok(au({ audio: { seconds: 180, fileLength: 4_000_000 } }));
  assert.ok(au({ audio: { seconds: undefined, fileLength: undefined } }));
  assert.equal(au({ audio: { fileLength: { toNumber: () => 9_000_000 } } }), null);
});
test('audioEntry: Jarvis own send (fromMe + sent.hasId) -> null; fromMe without ownJid -> null', () => {
  const sent = createSentMemory(); sent.recordId('A1');
  assert.equal(au({ key: { fromMe: true } }, { sent }), null);
  assert.equal(audioEntry({ type: 'notify', ownJid: '', sent: createSentMemory(), disabledChats: HC, m: { ...msg({ key: { fromMe: true } }), message: { audioMessage: {} } } }), null);
});
test('audioEntry: text message -> null', () => {
  assert.equal(audioEntry({ type: 'notify', ownJid: OWN, sent: createSentMemory(), disabledChats: HC, m: msg() }), null);
});

test('contactEntries: contact, @lid, groupe', () => {
  const r = contactEntries([
    { id: '212600000001@s.whatsapp.net', name: 'Ali', notify: 'x' },
    { id: '999@lid', verifiedName: 'Biz', phoneNumber: '212600000002@s.whatsapp.net' },
    { id: '888@lid', notify: 'Push', phoneNumber: '+212 600-000003' },
    { id: '123-456@g.us', subject: 'Équipe' },
  ]);
  assert.deepEqual(r, [
    { jid: '212600000001@s.whatsapp.net', name: 'Ali', phone: '212600000001', kind: 'contact' },
    { jid: '999@lid', name: 'Biz', phone: '212600000002', kind: 'contact' },
    { jid: '888@lid', name: 'Push', phone: '212600000003', kind: 'contact', weak: true },
    { jid: '123-456@g.us', name: 'Équipe', phone: '', kind: 'group' },
  ]);
});
test('contactEntries: exclusions et troncature', () => {
  assert.deepEqual(contactEntries([{ id: 'status@broadcast', name: 'S' }, { name: 'sans jid' }, null, {}]), []);
  assert.deepEqual(contactEntries(undefined), []);
  assert.equal(contactEntries([{ id: '1@s.whatsapp.net', name: 'a'.repeat(300) }])[0].name.length, 120);
  assert.equal(contactEntries([{ id: '1@s.whatsapp.net:5@s.whatsapp.net' }])[0].name, '');
});

// ---- Self-chat sans balise ----
const LID = '99999@lid';
test('self-chat fromMe untagged -> inbox with tag prepended and self:true', () => {
  const r = classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: OWN, fromMe: true }, text: 'quoi de neuf' }), ownJid: OWN, sent: createSentMemory() });
  assert.deepEqual(r, { action: 'inbox', payload: { id: 'A1', group: OWN, from: OWN, text: '#mrjar quoi de neuf', self: true } });
});
test('self-chat already tagged -> not double-tagged', () => {
  const r = classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: OWN, fromMe: true }, text: '#mrjar oui 3' }), ownJid: OWN, sent: createSentMemory() });
  assert.equal(r.payload.text, '#mrjar oui 3'); assert.equal(r.payload.self, true);
});
test('self-chat via @lid + remoteJidAlt=ownJid -> inbox self', () => {
  const r = classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: LID, remoteJidAlt: OWN, fromMe: true }, text: 'salut' }), ownJid: OWN, sent: createSentMemory() });
  assert.equal(r.action, 'inbox'); assert.equal(r.payload.self, true); assert.equal(r.payload.group, LID);
});
test('self-chat Jarvis echo (sent id or text) -> ignore', () => {
  const s1 = createSentMemory(); s1.recordId('A1');
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: OWN, fromMe: true }, text: 'Présent.' }), ownJid: OWN, sent: s1 }).action, 'ignore');
  const s2 = createSentMemory(); s2.recordText('Présent.');
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: OWN, fromMe: true, id: 'Z' }, text: 'Présent.' }), ownJid: OWN, sent: s2 }).action, 'ignore');
});
test('untagged fromMe in another chat or group stays ignored; tagged one has no self flag', () => {
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { fromMe: true }, text: 'salut' }), ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
  assert.equal(classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: 'salut' }), ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
  assert.equal('self' in classifyMessage({ type: 'notify', m: msg({ key: { fromMe: true }, text: '#mrjar x' }), ownJid: OWN, sent: createSentMemory() }).payload, false);
});
test('self-chat third party (not fromMe) unchanged: untagged ignored', () => {
  assert.equal(classifyMessage({ type: 'notify', m: dm({ key: { remoteJid: OWN }, text: 'salut' }), ownJid: OWN, sent: createSentMemory() }).action, 'ignore');
});

test('self-chat: forwarded message is ignored', () => {
  const m = dm({ key: { remoteJid: OWN, fromMe: true }, text: 'transféré' });
  m.message = { extendedTextMessage: { text: 'transféré', contextInfo: { isForwarded: true } } };
  assert.deepEqual(classifyMessage({ type: 'notify', m, ownJid: OWN, sent: createSentMemory() }), { action: 'ignore' });
});

test('senderContacts: expéditeur de groupe sous @lid ET numéro, nom faible ; ignore fromMe/sans nom', () => {
  const m = { key: { remoteJid: 'g@g.us', participant: '115418773647518@lid', participantAlt: '212600000001@s.whatsapp.net' }, pushName: 'Hind Ratib' };
  const r = contactEntries(senderContacts(m));
  assert.deepEqual(r.map((c) => [c.jid, c.name, c.phone, c.weak]), [['115418773647518@lid', 'Hind Ratib', '212600000001', true], ['212600000001@s.whatsapp.net', 'Hind Ratib', '212600000001', true]]);
  assert.deepEqual(senderContacts({ ...m, key: { ...m.key, fromMe: true } }), []);
  assert.deepEqual(senderContacts({ ...m, pushName: '' }), []);
});

test('groupContacts: groupe + participants (numéro et @lid), sans nom', () => {
  const r = contactEntries(groupContacts({ 'g@g.us': { id: 'g@g.us', subject: 'Équipe', participants: [{ id: '777@lid', phoneNumber: '212600000005@s.whatsapp.net' }, { id: '212600000006@s.whatsapp.net', lid: '888@lid' }, { id: 'x' }] } }));
  assert.deepEqual(r.map((c) => [c.jid, c.name, c.phone]), [['g@g.us', 'Équipe', ''], ['777@lid', '', '212600000005'], ['212600000005@s.whatsapp.net', '', '212600000005'], ['212600000006@s.whatsapp.net', '', '212600000006'], ['888@lid', '', '212600000006']]);
});
test('chatContacts: conversations ouvertes, nom privé faible, groupe nommé', () => {
  const r = contactEntries(chatContacts([{ id: '212600000007@s.whatsapp.net', name: 'Sara' }, { id: 'g2@g.us', name: 'Bénévoles' }, { id: 'status@broadcast' }, null]));
  assert.deepEqual(r.map((c) => [c.jid, c.name, c.weak ?? false, c.kind]), [['212600000007@s.whatsapp.net', 'Sara', true, 'contact'], ['g2@g.us', 'Bénévoles', false, 'group']]);
});

import { fileEntry } from './context.mjs';
test('fileEntry : document en privé, image en groupe, trop gros, hors notify', () => {
  const sent = { hasId: () => false }, none = new Set();
  const doc = { key: { remoteJid: '212600000000@s.whatsapp.net', id: 'ABCDEFGHIJ', fromMe: false }, pushName: 'Sara', messageTimestamp: 1700000000, message: { documentMessage: { fileName: 'devis.pdf', mimetype: 'application/pdf', fileLength: 1000, caption: 'à ranger' } } };
  const e = fileEntry({ type: 'notify', m: doc, ownJid: '212611111111@s.whatsapp.net', sent, disabledChats: none });
  assert.equal(e.filename, 'devis.pdf'); assert.equal(e.mime, 'application/pdf'); assert.equal(e.caption, 'à ranger'); assert.equal(e.from, '212600000000@s.whatsapp.net');
  const img = { key: { remoteJid: '1203@g.us', id: 'IMG12345678', participant: '212622222222@s.whatsapp.net' }, message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 5000 } } };
  const g = fileEntry({ type: 'notify', m: img, ownJid: '', sent, disabledChats: none });
  assert.match(g.filename, /^image-IMG12345\.jpeg$/); assert.equal(g.from, '212622222222@s.whatsapp.net');
  assert.equal(fileEntry({ type: 'notify', m: { ...doc, message: { documentMessage: { fileLength: 11_000_000 } } }, ownJid: '', sent, disabledChats: none }), null);
  assert.equal(fileEntry({ type: 'append', m: doc, ownJid: '', sent, disabledChats: none }), null);
  assert.equal(fileEntry({ type: 'notify', m: doc, ownJid: '', sent, disabledChats: new Set(['212600000000@s.whatsapp.net']) }), null);
});

test('classifyMessage : le message cité accompagne la demande ; vocal transféré marqué', () => {
  const ownJid = '212611111111@s.whatsapp.net', sent = { hasId: () => false, hasText: () => false };
  const m = { key: { remoteJid: ownJid, id: 'Q1', fromMe: true }, message: { extendedTextMessage: { text: '#mrjar', contextInfo: { quotedMessage: { conversation: 'ajoute Hind' } } } } };
  assert.equal(classifyMessage({ type: 'notify', m, ownJid, sent }).payload.quoted, 'ajoute Hind');
  const a = { key: { remoteJid: ownJid, id: 'V1', fromMe: true }, message: { audioMessage: { seconds: 5, contextInfo: { isForwarded: true } } } };
  assert.equal(audioEntry({ type: 'notify', m: a, ownJid, sent, disabledChats: new Set() }).forwarded, true);
});
