import type { D1Like } from "./gallery-d1";
import { formatCasablanca } from "./pm-time";

const DAY = 86_400_000;
const MAX_TEXT = 2000;
const LINE_TEXT = 300;
const MAX_OUT = 6000;
const FUTURE_SLACK = 5 * 60_000;

/** Commande « historique on|off|statut » (texte sans tag) ; null sinon. */
export function parseHistoryCommand(text: string): "on" | "off" | "statut" | null {
    const m = /^historique\s+(on|off|statut)[\s!.]*$/i.exec(text.trim());
    return m ? (m[1].toLowerCase() as "on" | "off" | "statut") : null;
}

/** true si nouvellement activé, false si déjà actif (enabled_at conservé). */
export async function enableChat(db: D1Like, chat: string, by: string, now: number): Promise<boolean> {
    const r = await db.prepare("INSERT OR IGNORE INTO wa_chat_history(chat_jid, enabled, enabled_at, enabled_by) VALUES (?, 1, ?, ?) RETURNING chat_jid")
        .bind(chat, now, by).first();
    return !!r;
}

/** true si le chat était activé (sinon rien n'a été désactivé). */
export async function disableChat(db: D1Like, chat: string): Promise<boolean> {
    const existed = !!(await db.prepare("SELECT 1 AS x FROM wa_chat_history WHERE chat_jid=?").bind(chat).first());
    // Drapeau d'abord : un recordHistory concurrent est alors rejeté et ne peut pas réinsérer après l'opt-out.
    await db.prepare("DELETE FROM wa_chat_history WHERE chat_jid=?").bind(chat).run();
    await db.prepare("DELETE FROM wa_history WHERE chat_jid=?").bind(chat).run();
    return existed;
}

export async function chatStatus(db: D1Like, chat: string, now: number): Promise<{ enabled: boolean; count: number; enabledAt: number | null }> {
    const c = await db.prepare("SELECT enabled_at FROM wa_chat_history WHERE chat_jid=? AND enabled=1").bind(chat).first<{ enabled_at: number }>();
    if (!c) return { enabled: false, count: 0, enabledAt: null };
    const n = await db.prepare("SELECT COUNT(*) AS n FROM wa_history WHERE chat_jid=? AND ts>=?").bind(chat, now - 30 * DAY).first<{ n: number }>();
    return { enabled: true, count: n?.n ?? 0, enabledAt: c.enabled_at };
}

export async function enabledChats(db: D1Like): Promise<string[]> {
    return (await db.prepare("SELECT chat_jid FROM wa_chat_history WHERE enabled=1 ORDER BY chat_jid").all<{ chat_jid: string }>()).results.map(r => r.chat_jid);
}

export async function recordHistory(
    db: D1Like,
    m: { id: string; chat: string; phone: string; name: string; text: string; ts: number },
    now: number,
): Promise<boolean> {
    const text = m.text.trim().slice(0, MAX_TEXT);
    if (!text) return false;
    const ts = m.ts > now + FUTURE_SLACK ? now : m.ts;
    if (ts < now - 30 * DAY) return false;
    const r = await db.prepare(
        `INSERT OR IGNORE INTO wa_history(chat_jid, wa_id, phone, sender_name, text, ts, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM wa_chat_history WHERE chat_jid=? AND enabled=1)
         RETURNING id`
    ).bind(m.chat, m.id, m.phone, m.name, text, ts, now, m.chat).first();
    return !!r;
}

type Row = { sender_name: string; text: string; ts: number };

/** Lignes déjà formatées, ordre chronologique ; supprime d'abord les plus anciennes au-delà de MAX_OUT. */
function format(rowsDesc: Row[]): string {
    const one = (v: string) => v.replace(/\s+/g, " ").trim();
    const lines = rowsDesc.map(r => `[${formatCasablanca(r.ts)}] ${one(r.sender_name) || "Inconnu"}: ${one(r.text).slice(0, LINE_TEXT)}`);
    const kept: string[] = [];
    let total = 0;
    for (const l of lines) {
        const add = l.length + (kept.length ? 1 : 0);
        if (total + add > MAX_OUT) break;
        kept.push(l);
        total += add;
    }
    return kept.reverse().join("\n");
}

const cap = (n: number, max: number) => Math.min(max, Math.max(1, Math.floor(n) || 1));

export async function recentHistory(db: D1Like, chat: string, limit: number, now: number): Promise<string> {
    const rows = (await db.prepare(
        "SELECT sender_name, text, ts FROM wa_history WHERE chat_jid=? AND ts>=? AND ts<=? ORDER BY ts DESC, id DESC LIMIT ?"
    ).bind(chat, now - 30 * DAY, now + FUTURE_SLACK, cap(limit, 100)).all<Row>()).results;
    return format(rows);
}

export async function searchHistory(
    db: D1Like,
    chat: string,
    q: { query: string; since?: number; until?: number; limit: number },
    now: number,
): Promise<string> {
    const query = q.query.trim();
    if (!query) throw new Error("Requête vide");
    // ponytail: LIKE, FTS5 si le volume l'exige
    const like = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = (await db.prepare(
        `SELECT sender_name, text, ts FROM wa_history
         WHERE chat_jid=? AND text LIKE ? ESCAPE '\\' AND ts>=? AND ts<=? ORDER BY ts DESC, id DESC LIMIT ?`
    ).bind(chat, like, Math.max(q.since ?? 0, now - 30 * DAY), q.until ?? now + FUTURE_SLACK, cap(q.limit, 50)).all<Row>()).results;
    return format(rows);
}

export async function purgeHistory(db: D1Like, now: number, days = 30): Promise<void> {
    await db.prepare("DELETE FROM wa_history WHERE ts<?").bind(now - days * DAY).run();
}

/** Comptes uniquement, jamais de texte. */
export async function historySummary(db: D1Like, now: number): Promise<{ chat_jid: string; enabled_at: number; count: number; oldest: number | null }[]> {
    return (await db.prepare(
        `SELECT c.chat_jid AS chat_jid, c.enabled_at AS enabled_at, COUNT(h.id) AS count, MIN(h.ts) AS oldest
         FROM wa_chat_history c LEFT JOIN wa_history h ON h.chat_jid=c.chat_jid AND h.ts>=?
         WHERE c.enabled=1 GROUP BY c.chat_jid ORDER BY c.chat_jid`
    ).bind(now - 30 * DAY).all<{ chat_jid: string; enabled_at: number; count: number; oldest: number | null }>()).results;
}
