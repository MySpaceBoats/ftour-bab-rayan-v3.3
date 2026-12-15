import type { D1Like } from "./gallery-d1";

export type ActionStatus = "pending" | "done" | "cancelled" | "expired" | "failed";
export type ActionRow = {
    id: number; kind: string; payload: string; summary: string;
    author_phone: string; author_level: "member" | "admin";
    status: ActionStatus; created_at: number; expires_at: number;
    executed_at: number | null; result: string | null;
};
type Who = { phone: string; level: "member" | "admin" };

const TTL_MS = 10 * 60_000;
const COLS = "id, kind, payload, summary, author_phone, author_level, status, created_at, expires_at, executed_at, result";

export async function proposeAction(
    db: D1Like,
    a: { kind: string; payload: unknown; summary: string; author: Who },
    now: number,
): Promise<number> {
    const r = await db.prepare(
        "INSERT INTO jarvis_actions(kind, payload, summary, author_phone, author_level, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
    ).bind(a.kind, JSON.stringify(a.payload ?? null), a.summary, a.author.phone, a.author.level, now, now + TTL_MS).first<{ id: number }>();
    return r!.id;
}

export async function pendingFor(db: D1Like, phone: string, now: number): Promise<ActionRow[]> {
    return (await db.prepare(
        `SELECT ${COLS} FROM jarvis_actions WHERE author_phone=? AND status='pending' AND expires_at>? ORDER BY id DESC`,
    ).bind(phone, now).all<ActionRow>()).results;
}

export async function claimForExecution(
    db: D1Like, id: number, by: Who, now: number,
): Promise<{ ok: true; row: ActionRow } | { ok: false; reason: "not_found" | "not_pending" | "expired" | "forbidden" }> {
    const row = await db.prepare(`SELECT ${COLS} FROM jarvis_actions WHERE id=?`).bind(id).first<ActionRow>();
    if (!row) return { ok: false, reason: "not_found" };
    if (row.status !== "pending") return { ok: false, reason: "not_pending" };
    if (row.expires_at <= now) {
        await db.prepare("UPDATE jarvis_actions SET status='expired' WHERE id=? AND status='pending'").bind(id).run();
        return { ok: false, reason: "expired" };
    }
    if (by.level !== "admin" && by.phone !== row.author_phone) return { ok: false, reason: "forbidden" };
    // Claim atomique : status=done provisoire ; finishAction pose le statut final.
    const won = await db.prepare(
        "UPDATE jarvis_actions SET status='done', executed_at=? WHERE id=? AND status='pending' AND expires_at>? RETURNING id",
    ).bind(now, id, now).first<{ id: number }>();
    if (!won) return { ok: false, reason: "not_pending" };
    return { ok: true, row: { ...row, status: "done", executed_at: now } };
}

export async function finishAction(db: D1Like, id: number, ok: boolean, result: string, now: number): Promise<void> {
    await db.prepare("UPDATE jarvis_actions SET status=?, result=?, executed_at=? WHERE id=? AND status='done'")
        .bind(ok ? "done" : "failed", result, now, id).run();
}

/** true only if a pending row was actually cancelled. */
export async function cancelAction(db: D1Like, id: number, by: Who, now: number): Promise<boolean> {
    const r = await db.prepare(
        "UPDATE jarvis_actions SET status='cancelled', executed_at=? WHERE id=? AND status='pending' AND (author_phone=? OR ?='admin') RETURNING id",
    ).bind(now, id, by.phone, by.level).first<{ id: number }>();
    return !!r;
}

export async function listActions(db: D1Like, limit = 20): Promise<ActionRow[]> {
    return (await db.prepare(`SELECT ${COLS} FROM jarvis_actions ORDER BY id DESC LIMIT ?`).bind(limit).all<ActionRow>()).results;
}

export async function expireOld(db: D1Like, now: number): Promise<number> {
    const r = await db.prepare("UPDATE jarvis_actions SET status='expired' WHERE status='pending' AND expires_at<=? RETURNING id").bind(now).all();
    return r.results.length;
}
