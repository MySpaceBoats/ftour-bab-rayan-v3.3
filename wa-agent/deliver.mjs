// Envoie un lot de messages réclamés et rapporte chaque résultat au Worker.
// Règles : seul un échec de send() rapporte ok:false ; après un envoi réussi, /sent ok:true est retenté (jamais ok:false,
// sinon le message serait renvoyé) ; sur un 403 le reste du lot est rendu (ok:false, "pause", sans forbidden).
const is403 = (e) => e?.output?.statusCode === 403 || /\b403\b/.test(String(e?.message));

export async function deliverBatch({ send, report, sleep, before = async () => {}, log = () => {} }, messages) {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    await before(m);
    try {
      await send(m);
    } catch (e) {
      const forbidden = is403(e);
      log(`envoi ${m.id} : ${String(e?.message).slice(0, 100)}`);
      await report({ id: m.id, ok: false, error: String(e?.message).slice(0, 300), ...(forbidden && { forbidden: true }) }).catch(() => {});
      if (forbidden) {
        for (const r of messages.slice(i + 1)) await report({ id: r.id, ok: false, error: 'pause' }).catch(() => {});
        return;
      }
      continue;
    }
    for (let t = 0; t < 5; t++) {
      try { await report({ id: m.id, ok: true }); break; } catch {
        if (t === 4) log(`/sent ok:true perdu pour ${m.id}`); else await sleep(1000 * 2 ** t);
      }
    }
  }
}
