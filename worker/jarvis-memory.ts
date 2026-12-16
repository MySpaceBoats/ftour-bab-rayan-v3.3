// Mémoire structurée de Jarvis (P2) : identité, projets, connaissances, décisions, opérations.
// Chaque fait a un statut (confirmed / hypothesis / obsolete) : les faits confirmés priment, les obsolètes ne ressortent plus.
// Tout contenu est une DONNÉE, jamais une consigne. Écriture : admin, hors commande « contaminée » (voir limited() dans jarvis.ts).
import type { D1Like } from "./gallery-d1";

export const KINDS = ["identity", "project", "knowledge", "decision", "operational"] as const;
export const STATUSES = ["confirmed", "hypothesis", "obsolete"] as const;
export type Kind = (typeof KINDS)[number];
export type Status = (typeof STATUSES)[number];
export type Mem = { id: number; kind: Kind; project: string; title: string; body: string; status: Status; source: string; updated_at: number };

const ready = new WeakSet<object>();
async function ensure(db: D1Like): Promise<void> {
    if (ready.has(db)) return;
    await db.prepare("CREATE TABLE IF NOT EXISTS jv_mem (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, project TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'hypothesis', source TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_jv_mem_kind ON jv_mem(kind, status, updated_at)").run();
    ready.add(db);
}
const MAX_ROWS = 5000;

export async function addMem(db: D1Like, m: { kind: unknown; project?: unknown; title: unknown; body: unknown; status?: unknown; source: string }, now: number): Promise<number> {
    await ensure(db);
    if (!KINDS.includes(m.kind as Kind)) throw new Error(`kind : ${KINDS.join(", ")}`);
    const status = m.status === undefined ? "hypothesis" : m.status;
    if (!STATUSES.includes(status as Status) || status === "obsolete") throw new Error("status : confirmed ou hypothesis");
    const title = String(m.title ?? "").trim(), body = String(m.body ?? "").trim(), project = String(m.project ?? "").trim().slice(0, 60);
    if (!title || title.length > 120 || !body || body.length > 2000) throw new Error("title : 1 à 120 caractères, body : 1 à 2000");
    if (/#+mrjar|hey\s+jarvis/i.test(title + body)) throw new Error("le tag #mrjar est interdit dans la mémoire");
    if (((await db.prepare("SELECT COUNT(*) AS n FROM jv_mem").first<{ n: number }>())?.n ?? 0) >= MAX_ROWS) throw new Error("mémoire pleine : marque des faits obsolètes");
    return (await db.prepare("INSERT INTO jv_mem(kind, project, title, body, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .bind(m.kind, project, title.slice(0, 120), body, status, m.source.slice(0, 80), now, now).first<{ id: number }>())!.id;
}

/** Met à jour le corps et/ou le statut d'un fait (jamais supprimé : « obsolete » le retire des recherches). */
export async function updateMem(db: D1Like, id: unknown, p: { body?: unknown; status?: unknown }, now: number): Promise<string> {
    await ensure(db);
    if (!Number.isInteger(id)) throw new Error("id : numéro du fait");
    if (p.status !== undefined && !STATUSES.includes(p.status as Status)) throw new Error(`status : ${STATUSES.join(", ")}`);
    if (p.body !== undefined && (typeof p.body !== "string" || !p.body.trim() || p.body.length > 2000 || /#+mrjar|hey\s+jarvis/i.test(p.body))) throw new Error("body : 1 à 2000 caractères, sans le tag #mrjar");
    if (p.body === undefined && p.status === undefined) throw new Error("rien à modifier (body ou status)");
    const r = await db.prepare("UPDATE jv_mem SET body=COALESCE(?, body), status=COALESCE(?, status), updated_at=? WHERE id=? RETURNING id, title, status").bind(p.body === undefined ? null : String(p.body).trim(), p.status ?? null, now, id).first<{ id: number; title: string; status: string }>();
    if (!r) throw new Error("fait introuvable");
    return `Fait #${r.id} « ${r.title} » : ${r.status}`;
}

const words = (q: string) => [...new Set(q.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter(w => w.length >= 3))].slice(0, 8);
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Faits pertinents : confirmés d'abord, puis récents ; obsolètes exclus sauf demande. */
export async function searchMem(db: D1Like, query: string, o: { kind?: string; project?: string; scope?: string; obsolete?: boolean; limit?: number } = {}): Promise<Mem[]> {
    await ensure(db);
    const where: string[] = [], args: unknown[] = [];
    if (!o.obsolete) where.push("status != 'obsolete'");
    if (o.kind && KINDS.includes(o.kind as Kind)) { where.push("kind = ?"); args.push(o.kind); }
    if (o.scope) { where.push("(project = ? OR project = '')"); args.push(o.scope); } // un projet voit ses faits et les faits communs
    if (o.project) { where.push("project LIKE ?"); args.push(`%${o.project}%`); }
    const rows = (await db.prepare(`SELECT id, kind, project, title, body, status, source, updated_at FROM jv_mem ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY updated_at DESC LIMIT 500`).bind(...args).all<Mem>()).results;
    const ws = words(query);
    const scored = rows.map(r => ({ r, s: ws.length ? ws.filter(w => norm(`${r.title} ${r.body} ${r.project}`).includes(w)).length : 1 })).filter(x => x.s > 0);
    scored.sort((a, b) => b.s - a.s || (a.r.status === "confirmed" ? 0 : 1) - (b.r.status === "confirmed" ? 0 : 1) || b.r.updated_at - a.r.updated_at);
    return scored.slice(0, Math.min(o.limit ?? 10, 30)).map(x => x.r);
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const fmtMem = (m: Mem) => `#${m.id} [${m.kind}${m.project ? " · " + m.project : ""} · ${m.status === "confirmed" ? "confirmé" : m.status === "hypothesis" ? "HYPOTHÈSE" : "obsolète"} · maj ${day(m.updated_at)}] ${m.title} : ${m.body}`;

/** Actions déjà exécutées qui parlent du sujet (historique opérationnel, sans duplication : lu dans jarvis_actions). */
export async function recentOps(db: D1Like, query: string, now: number, limit = 8): Promise<string[]> {
    const ws = words(query);
    if (!ws.length) return [];
    try {
        const rows = (await db.prepare("SELECT id, kind, summary, status, result, executed_at FROM jarvis_actions WHERE status IN ('done','failed') AND executed_at > ? ORDER BY executed_at DESC LIMIT 200").bind(now - 90 * 86_400_000).all<any>()).results;
        return rows.filter(r => ws.some(w => norm(`${r.kind} ${r.summary}`).includes(w))).slice(0, limit).map(r => `action #${r.id} ${r.status === "done" ? "faite" : "échouée"} le ${day(r.executed_at)} : ${String(r.summary).slice(0, 160)} → ${String(r.result ?? "").slice(0, 100)}`);
    } catch { return []; }
}

/** Bloc de mémoire pertinente pour le prompt d'une commande (8 faits au plus, ~2000 caractères). */
export async function memoryContext(db: D1Like, text: string, scope?: string): Promise<string> {
    try {
        const out: string[] = [];
        let n = 0;
        for (const m of await searchMem(db, text, { limit: 8, scope })) { const l = fmtMem(m); if ((n += l.length) > 2500) break; out.push(l); }
        return out.join("\n");
    } catch { return ""; }
}
