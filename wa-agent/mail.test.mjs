import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMail, loadBoxes, OPS } from './mail.mjs';

const boxes = loadBoxes(JSON.stringify({ 'A@myspace.boats': 'x', 'afest@brighterminds.fr': 'x', 'pas-une-adresse': 'x', 'b@heartfulness.ma': '' }));

test('liste fermée : brighterminds.fr, adresses invalides et mots de passe vides exclus', () => {
  assert.deepEqual([...boxes.keys()], ['a@myspace.boats']);
});
test('boîte hors liste refusée avant toute connexion', async () => {
  for (const op of ['list', 'read', 'send', 'move', 'folders']) {
    const [s, o] = await handleMail(op, { box: 'afest@brighterminds.fr', uid: 1, to: 'a@b.co', subject: 's', text: 't', to_: 'x' }, boxes);
    assert.equal(s, 400, op); assert.match(o.error, /inconnue ou exclue/);
  }
});
test('sans secret : 503 ; opération inconnue : 404', async () => {
  assert.equal((await handleMail('list', {}, new Map()))[0], 503);
  assert.equal((await handleMail('delete', {}, boxes))[0], 404); // aucune suppression exposée
  assert.ok(!('delete' in OPS) && !('expunge' in OPS));
});
test('validation des champs (avant IMAP/SMTP)', async () => {
  const b = { box: 'a@myspace.boats' };
  assert.equal((await handleMail('read', { ...b, uid: 0 }, boxes))[0], 400);
  assert.equal((await handleMail('send', { ...b, to: 'a@b.co,c@d.co', subject: 's', text: 't' }, boxes))[0], 400);
  assert.equal((await handleMail('send', { ...b, to: 'a@b.co', subject: 's\nBcc: x', text: 't' }, boxes))[0], 400);
  assert.equal((await handleMail('move', { ...b, uid: 1, to: 'INBOX' }, boxes))[0], 400);
});

test('mot de passe commun : toute adresse valide sauf brighterminds.fr', () => {
  const b = loadBoxes('  motdepasse  ');
  assert.equal(b.get('x@y.ma'), 'motdepasse');
  assert.ok(b.has('contact@heartfulness.ma'));
  assert.ok(!b.has('contact@brighterminds.fr') && !b.has('pas-une-adresse'));
  assert.equal(loadBoxes('').size, 0);
});
test('mot de passe commun : brighterminds.fr refusé avant connexion', async () => {
  const [s] = await handleMail('list', { box: 'Contact@Brighterminds.FR' }, loadBoxes('pw'));
  assert.equal(s, 400);
});
