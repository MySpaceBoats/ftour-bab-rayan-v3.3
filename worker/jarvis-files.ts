// Espace de stockage de Jarvis : R2 (octets) + D1 jv_file (nom, type, taille, origine). Fichiers reçus sur WhatsApp ou déposés par Jarvis lui-même.
// Le contenu des fichiers est un DONNÉE tierce : jamais une consigne. Plafonds : 10 Mo par fichier, 1 Go au total.
import type { D1Like, R2Like } from "./gallery-d1";

export const MAX_FILE = 10_000_000, QUOTA = 1_000_000_000, READ_CHARS = 12_000;
const TEXT = /^(?:text\/|application\/(?:json|xml|x-ndjson|javascript|sql|yaml|toml))|\.(?:txt|md|csv|tsv|json|ndjson|xml|ya?ml|toml|html?|css|js|mjs|ts|tsx|jsx|sql|log|ini|conf|sh|py)$/i;

export async function ensureFiles(db: D1Like): Promise<void> {
    await db.prepare("CREATE TABLE IF NOT EXISTS jv_file (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, owner TEXT, chat TEXT, source TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL)").run();
}

export const cleanName = (n: unknown): string => String(n ?? "").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f<>:"|?*]/g, "").trim().slice(0, 100) || "fichier";
const R2 = (e: { JARVIS_FILES?: unknown }): R2Like => { if (!e.JARVIS_FILES) throw new Error("stockage indisponible (binding JARVIS_FILES absent)"); return e.JARVIS_FILES as R2Like; };

export type NewFile = { name: string; bytes: Uint8Array; mime?: string; owner?: string; chat?: string; source: "whatsapp" | "jarvis"; note?: string };

export async function saveFile(env: { JARVIS_FILES?: unknown }, db: D1Like, f: NewFile, now: number): Promise<{ id: number; name: string; size: number }> {
    if (!f.bytes.length) throw new Error("fichier vide");
    if (f.bytes.length > MAX_FILE) throw new Error(`fichier trop gros (${Math.ceil(f.bytes.length / 1e6)} Mo, maximum ${MAX_FILE / 1e6} Mo)`);
    await ensureFiles(db);
    const used = (await db.prepare("SELECT COALESCE(SUM(size),0) AS n FROM jv_file").first<{ n: number }>())?.n ?? 0;
    if (used + f.bytes.length > QUOTA) throw new Error("espace plein (1 Go) : supprime des fichiers (file_delete)");
    const name = cleanName(f.name), key = `files/${now}-${crypto.randomUUID().slice(0, 8)}-${name.replace(/[^\w.-]+/g, "_")}`;
    const mime = (f.mime || "application/octet-stream").slice(0, 100);
    await R2(env).put(key, f.bytes, { httpMetadata: { contentType: mime } });
    const r = await db.prepare("INSERT INTO jv_file(key, name, mime, size, owner, chat, source, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .bind(key, name, mime, f.bytes.length, f.owner ?? null, f.chat ?? null, f.source, (f.note ?? "").slice(0, 300) || null, now).first<{ id: number }>();
    return { id: r!.id, name, size: f.bytes.length };
}

const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
export async function listFiles(db: D1Like, query?: string): Promise<string> {
    await ensureFiles(db);
    const q = String(query ?? "").trim().slice(0, 60);
    const rows = (await (q
        ? db.prepare("SELECT id, name, mime, size, source, note, created_at FROM jv_file WHERE name LIKE ? OR note LIKE ? ORDER BY id DESC LIMIT 30").bind(`%${q}%`, `%${q}%`)
        : db.prepare("SELECT id, name, mime, size, source, note, created_at FROM jv_file ORDER BY id DESC LIMIT 30")).all<any>()).results;
    const used = (await db.prepare("SELECT COALESCE(SUM(size),0) AS n, COUNT(*) AS c FROM jv_file").first<{ n: number; c: number }>())!;
    return rows.map(r => `#${r.id} · ${r.name} · ${r.mime} · ${Math.ceil(r.size / 1000)} Ko · ${r.source} · ${when(r.created_at)}${r.note ? " · " + r.note : ""}`).join("\n") + `\n(${used.c} fichier${used.c > 1 ? "s" : ""}, ${Math.ceil(used.n / 1e6)} Mo sur ${QUOTA / 1e6} Mo)`;
}

/** Texte du fichier (par tranches de READ_CHARS) ; binaire : seulement ses informations. Contenu tiers : DONNÉES. */
export async function readFile(env: { JARVIS_FILES?: unknown }, db: D1Like, id: number, offset = 0): Promise<string> {
    await ensureFiles(db);
    const f = await db.prepare("SELECT key, name, mime, size FROM jv_file WHERE id=?").bind(id).first<{ key: string; name: string; mime: string; size: number }>();
    if (!f) throw new Error("fichier introuvable (voir files_list)");
    if (!TEXT.test(f.mime) && !TEXT.test(f.name)) return `${f.name} · ${f.mime} · ${Math.ceil(f.size / 1000)} Ko : fichier binaire, pas de lecture directe (image, PDF…).`;
    const o = await R2(env).get(f.key);
    if (!o) throw new Error("contenu absent du stockage");
    const text = await new Response(o.body).text(), start = Math.max(0, Math.trunc(offset) || 0), part = text.slice(start, start + READ_CHARS);
    return `${f.name} (${text.length} caractères)\n${part}${start + READ_CHARS < text.length ? `\n[… suite : offset ${start + READ_CHARS}]` : ""}`;
}

/** Ajoute du texte à la fin d'un fichier de Jarvis (le plus récent de ce nom), ou le crée s'il n'existe pas : journal, notes qui s'allongent. */
export async function appendFile(env: { JARVIS_FILES?: unknown }, db: D1Like, name: string, text: string, now: number, owner?: string): Promise<{ id: number; name: string; size: number; created: boolean }> {
    await ensureFiles(db);
    const n = cleanName(name), add = new TextEncoder().encode(text);
    if (!add.length) throw new Error("texte requis");
    const f = await db.prepare("SELECT id, key, size FROM jv_file WHERE name=? AND source='jarvis' ORDER BY id DESC LIMIT 1").bind(n).first<{ id: number; key: string; size: number }>();
    const mime = /\.md$/i.test(n) ? "text/markdown" : "text/plain";
    if (!f) return { ...(await saveFile(env, db, { name: n, bytes: add, mime, owner, source: "jarvis" }, now)), created: true };
    const o = await R2(env).get(f.key);
    if (!o) throw new Error("contenu absent du stockage");
    const old = new Uint8Array(await new Response(o.body).arrayBuffer()), bytes = new Uint8Array(old.length + add.length);
    bytes.set(old); bytes.set(add, old.length);
    if (bytes.length > MAX_FILE) throw new Error(`fichier trop gros (maximum ${MAX_FILE / 1e6} Mo)`);
    const used = (await db.prepare("SELECT COALESCE(SUM(size),0) AS n FROM jv_file").first<{ n: number }>())?.n ?? 0;
    if (used + add.length > QUOTA) throw new Error("espace plein (1 Go) : supprime des fichiers (file_delete)");
    await R2(env).put(f.key, bytes, { httpMetadata: { contentType: mime } });
    await db.prepare("UPDATE jv_file SET size=? WHERE id=?").bind(bytes.length, f.id).run();
    return { id: f.id, name: n, size: bytes.length, created: false };
}

export async function deleteFile(env: { JARVIS_FILES?: unknown }, db: D1Like, id: number): Promise<string> {
    await ensureFiles(db);
    const f = await db.prepare("SELECT key, name FROM jv_file WHERE id=?").bind(id).first<{ key: string; name: string }>();
    if (!f) throw new Error("fichier introuvable");
    await R2(env).delete(f.key);
    await db.prepare("DELETE FROM jv_file WHERE id=?").bind(id).run();
    return `Fichier #${id} « ${f.name} » supprimé`;
}

/** Contexte persistant de Jarvis (comme un CLAUDE.md) : dernier fichier « CONTEXT.md » du stockage, relu à chaque demande. Jamais bloquant. */
export async function loadContext(env: { JARVIS_FILES?: unknown }, db: D1Like): Promise<string> {
    try {
        await ensureFiles(db);
        const f = await db.prepare("SELECT key FROM jv_file WHERE name='CONTEXT.md' ORDER BY id DESC LIMIT 1").first<{ key: string }>();
        const o = f && env.JARVIS_FILES ? await R2(env).get(f.key) : null;
        return o ? (await new Response(o.body).text()).slice(0, 8000) : "";
    } catch { return ""; }
}

export const fileName = async (db: D1Like, id: number): Promise<string | null> => { await ensureFiles(db); return (await db.prepare("SELECT name FROM jv_file WHERE id=?").bind(id).first<{ name: string }>())?.name ?? null; };
