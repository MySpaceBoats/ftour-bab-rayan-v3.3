import type { D1Like } from "./gallery-d1";

export const MAX_CONTACTS = 200;
const MAX_NAME = 120;
export type ContactRow = { jid: string; name?: string; phone?: string; kind?: string };
export type Contact = { jid: string; name: string; phone: string; kind: "contact" | "group" };

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Upsert borné ; ligne invalide ignorée ; un nom vide n'écrase pas un nom existant. Retourne le nombre de lignes stockées. */
export async function upsertContacts(db: D1Like, rows: ContactRow[], now: number): Promise<number> {
    let n = 0;
    for (const r of rows.slice(0, MAX_CONTACTS)) {
        if (!r || typeof r.jid !== "string" || !r.jid.trim() || r.jid.length > 100) continue;
        const name = typeof r.name === "string" ? r.name.trim().slice(0, MAX_NAME) : "";
        const phone = typeof r.phone === "string" ? r.phone.replace(/\D/g, "").slice(0, 20) : "";
        const kind = r.kind === "group" ? "group" : "contact";
        await db.prepare(
            "INSERT INTO wa_contacts(jid, name, phone, kind, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(jid) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE wa_contacts.name END, phone=CASE WHEN excluded.phone<>'' THEN excluded.phone ELSE wa_contacts.phone END, kind=excluded.kind, updated_at=excluded.updated_at"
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
        if (name === q || (digits.length >= 5 && c.phone === digits)) s = 2;
        else if (name.includes(q) || (digits.length >= 3 && c.phone.includes(digits))) s = 1;
        if (s) scored.push({ c, s });
    }
    return scored.sort((a, b) => b.s - a.s || a.c.name.localeCompare(b.c.name)).slice(0, Math.max(1, limit)).map(x => x.c);
}

/** Jid connu : annuaire, ou conversation présente dans wa_history. */
export async function knownJid(db: D1Like, jid: string): Promise<{ jid: string; name: string; kind: string } | null> {
    const c = await db.prepare("SELECT jid, name, kind FROM wa_contacts WHERE jid=?").bind(jid).first<{ jid: string; name: string; kind: string }>();
    if (c) return c;
    const h = await db.prepare("SELECT 1 AS x FROM wa_history WHERE chat_jid=? LIMIT 1").bind(jid).first();
    return h ? { jid, name: "", kind: jid.endsWith("@g.us") ? "group" : "contact" } : null;
}

/** Liste des contacts les plus récemment mis à jour d'abord (annuaire sans requête). */
export async function listContacts(db: D1Like, limit = 30): Promise<Contact[]> {
    const n = Math.max(1, Math.min(Math.trunc(Number(limit)) || 30, 50));
    return (await db.prepare("SELECT jid, name, phone, kind FROM wa_contacts ORDER BY updated_at DESC, jid LIMIT ?").bind(n).all<Contact>()).results;
}
