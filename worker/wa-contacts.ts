import type { D1Like } from "./gallery-d1";

export const MAX_CONTACTS = 200;
const MAX_NAME = 120;
export type ContactRow = { jid: string; name?: string; phone?: string; kind?: string; weak?: boolean };
export type Contact = { jid: string; name: string; phone: string; kind: "contact" | "group" };

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Upsert borné ; ligne invalide ignorée ; un nom vide n'écrase pas un nom existant. Retourne le nombre de lignes stockées. */
export async function upsertContacts(db: D1Like, rows: ContactRow[], now: number): Promise<number> {
    let n = 0;
    for (const r of rows.slice(0, MAX_CONTACTS)) {
        if (!r || typeof r.jid !== "string" || !r.jid.trim() || r.jid.length > 100) continue;
        let name = typeof r.name === "string" ? r.name.trim().slice(0, MAX_NAME) : "";
        // Nom « weak » = pushName choisi par l'intéressé : préfixe « ~ » (non vérifié, comme l'historique) et n'écrase jamais un vrai nom.
        const weak = r.weak === true && name !== "";
        if (weak) name = "~" + name.replace(/^~+/, "");
        const phone = typeof r.phone === "string" ? r.phone.replace(/\D/g, "").slice(0, 20) : "";
        const kind = r.kind === "group" ? "group" : "contact";
        const nameSql = weak
            ? "CASE WHEN wa_contacts.name='' OR wa_contacts.name LIKE '~%' THEN excluded.name ELSE wa_contacts.name END"
            : "CASE WHEN excluded.name<>'' THEN excluded.name ELSE wa_contacts.name END";
        await db.prepare(
            `INSERT INTO wa_contacts(jid, name, phone, kind, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(jid) DO UPDATE SET name=${nameSql}, phone=CASE WHEN excluded.phone<>'' THEN excluded.phone ELSE wa_contacts.phone END, kind=excluded.kind, updated_at=excluded.updated_at`
        ).bind(r.jid.trim(), name, phone, kind, now).run();
        n++;
    }
    return n;
}

/** Recherche insensible à la casse/accents sur name et phone ; correspondance exacte d'abord. */
export async function searchContacts(db: D1Like, query: string, limit = 10): Promise<Contact[]> {
    const q = fold(String(query ?? "").trim());
    if (!q) return [];
    const digits = q.replace(/\D/g, "");
    const { results } = await db.prepare("SELECT jid, name, phone, kind FROM wa_contacts LIMIT 5000").all<Contact>();
    const scored: { c: Contact; s: number }[] = [];
    for (const c of results) {
        const name = fold(c.name);
        let s = 0;
        const lid = digits.length >= 8 && c.jid.startsWith(digits + "@"); // @mention WhatsApp = id @lid
        if (name === q || lid || (digits.length >= 5 && c.phone === digits)) s = 2;
        else if (name.includes(q) || (digits.length >= 3 && c.phone.includes(digits))) s = 1;
        if (s) scored.push({ c, s });
    }
    // Personnes vues seulement dans des groupes (historique), pas encore dans l'annuaire.
    const seen = new Set(results.map(c => c.phone).filter(Boolean));
    const hist = await db.prepare("SELECT phone, MAX(sender_name) AS name FROM wa_history WHERE phone<>'' AND sender_name<>'' GROUP BY phone LIMIT 5000").all<{ phone: string; name: string }>().catch(() => ({ results: [] as { phone: string; name: string }[] }));
    for (const h of hist.results) {
        if (seen.has(h.phone)) continue;
        const name = fold(h.name);
        const s = name === q || (digits.length >= 5 && h.phone === digits) ? 2 : name.includes(q) || (digits.length >= 3 && h.phone.includes(digits)) ? 1 : 0;
        if (s) scored.push({ c: { jid: h.phone + "@s.whatsapp.net", name: h.name, phone: h.phone, kind: "contact" }, s });
    }
    return scored.sort((a, b) => b.s - a.s || a.c.name.localeCompare(b.c.name)).slice(0, Math.max(1, limit)).map(x => x.c);
}

/** Jid connu : annuaire, ou conversation présente dans wa_history. */
export async function knownJid(db: D1Like, jid: string): Promise<{ jid: string; name: string; kind: string } | null> {
    const c = await db.prepare("SELECT jid, name, kind FROM wa_contacts WHERE jid=?").bind(jid).first<{ jid: string; name: string; kind: string }>();
    if (c) return c;
    const h = await db.prepare("SELECT 1 AS x FROM wa_history WHERE chat_jid=? LIMIT 1").bind(jid).first();
    if (h) return { jid, name: "", kind: jid.endsWith("@g.us") ? "group" : "contact" };
    const p = jid.endsWith("@s.whatsapp.net") ? await db.prepare("SELECT sender_name AS name FROM wa_history WHERE phone=? AND sender_name<>'' LIMIT 1").bind(jid.split("@")[0]).first<{ name: string }>() : null;
    return p ? { jid, name: p.name, kind: "contact" } : null;
}

/** Liste des contacts les plus récemment mis à jour d'abord (annuaire sans requête). */
export async function listContacts(db: D1Like, limit = 30): Promise<Contact[]> {
    const n = Math.max(1, Math.min(Math.trunc(Number(limit)) || 30, 50));
    return (await db.prepare("SELECT jid, name, phone, kind FROM wa_contacts ORDER BY updated_at DESC, jid LIMIT ?").bind(n).all<Contact>()).results;
}

/** Demande une resynchronisation de l'annuaire (idempotent : plusieurs demandes = une). */
export async function requestResync(db: D1Like, now: number): Promise<void> {
    await db.prepare("INSERT OR REPLACE INTO wa_resync(id, requested_at) VALUES (1, ?)").bind(now).run();
}

/** Consomme la demande (atomique) : true une seule fois par demande. */
export async function takeResync(db: D1Like): Promise<boolean> {
    return (await db.prepare("DELETE FROM wa_resync WHERE id=1 RETURNING id").first()) !== null;
}
