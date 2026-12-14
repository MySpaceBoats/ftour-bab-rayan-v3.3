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

/** Historique enregistré par défaut ; wa_chat_history ne porte que les opt-out (enabled=0). Réactive : true si un opt-out existait. */
export async function enableChat(db: D1Like, chat: string, _by: string, _now: number): Promise<boolean> {
    // ponytail: _by/_now conservés pour la signature d'appel, plus stockés (la ligne est supprimée).
    const r = await db.prepare("DELETE FROM wa_chat_history WHERE chat_jid=? RETURNING enabled").bind(chat).first<{ enabled: number }>();
    return !!r && r.enabled === 0;
}

/** Pose l'opt-out et efface l'historique du chat ; toujours true. */
// Un opt-out posé sous un jid @lid ne couvre pas le jid numéro de la même personne (et inversement).
export async function disableChat(db: D1Like, chat: string, now: number): Promise<boolean> {
    // Drapeau d'abord : un recordHistory concurrent est alors rejeté et ne peut pas réinsérer après l'opt-out.
    await db.prepare(
        "INSERT INTO wa_chat_history(chat_jid, enabled, enabled_at, enabled_by) VALUES (?, 0, ?, '') ON CONFLICT(chat_jid) DO UPDATE SET enabled=0, enabled_at=excluded.enabled_at"
    ).bind(chat, now).run();
    await db.prepare("DELETE FROM wa_history WHERE chat_jid=?").bind(chat).run();
    return true;
}

export async function chatStatus(db: D1Like, chat: string, now: number): Promise<{ enabled: boolean; count: number; since: number | null }> {
    const off = await db.prepare("SELECT 1 AS x FROM wa_chat_history WHERE chat_jid=? AND enabled=0").bind(chat).first();
    if (off) return { enabled: false, count: 0, since: null };
    const n = await db.prepare("SELECT COUNT(*) AS n, MIN(ts) AS since FROM wa_history WHERE chat_jid=? AND ts>=?").bind(chat, now - 30 * DAY).first<{ n: number; since: number | null }>();
    return { enabled: true, count: n?.n ?? 0, since: n?.since ?? null };
}

export async function disabledChats(db: D1Like): Promise<string[]> {
    return (await db.prepare("SELECT chat_jid FROM wa_chat_history WHERE enabled=0 ORDER BY chat_jid").all<{ chat_jid: string }>()).results.map(r => r.chat_jid);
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
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM wa_chat_history WHERE chat_jid=? AND enabled=0)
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

/** Comptes uniquement, jamais de texte. Un chat par ligne s'il a des messages ; les opt-out sont signalés (disabled). */
export async function historySummary(db: D1Like, now: number): Promise<{ chat_jid: string; count: number; oldest: number | null; disabled: boolean }[]> {
    const rows = (await db.prepare(
        `SELECT h.chat_jid AS chat_jid, COUNT(*) AS count, MIN(h.ts) AS oldest,
                EXISTS (SELECT 1 FROM wa_chat_history c WHERE c.chat_jid=h.chat_jid AND c.enabled=0) AS disabled
         FROM wa_history h WHERE h.ts>=? GROUP BY h.chat_jid
         UNION ALL
         SELECT c.chat_jid, 0, NULL, 1 FROM wa_chat_history c
         WHERE c.enabled=0 AND NOT EXISTS (SELECT 1 FROM wa_history h WHERE h.chat_jid=c.chat_jid AND h.ts>=?)
         ORDER BY chat_jid`
    ).bind(now - 30 * DAY, now - 30 * DAY).all<{ chat_jid: string; count: number; oldest: number | null; disabled: number }>()).results;
    return rows.map(r => ({ ...r, disabled: !!r.disabled }));
}
