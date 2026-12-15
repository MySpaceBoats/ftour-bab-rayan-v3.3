import type { D1Like } from "./gallery-d1";
import { dailyCap, normalizePhone } from "./wa-core";

export type WaGroup = { jid: string; name: string };
export type WaState = { status: string; qr: string | null; phone: string | null; groups: WaGroup[]; paused_until: number; line_start: string | null };
export type WaMember = { phone: string; name: string; level: "member" | "admin" };
export type WaOut = { id: number; group_jid: string; text: string };

const DAY = 86_400_000;
const STALE = 5 * 60_000;
const MAX_TRIES = 3;
const MAX_RETAKE_TRIES = 2; // a stale `sending` row is retaken once at most

export async function getState(db: D1Like): Promise<WaState> {
    const r = await db.prepare("SELECT status, qr, phone, groups, paused_until, line_start FROM wa_state WHERE id=1").first<any>();
    let groups: WaGroup[] = [];
    try { groups = JSON.parse(r?.groups ?? "[]"); } catch { /* corrupt -> empty */ }
    return { status: r?.status ?? "idle", qr: r?.qr ?? null, phone: r?.phone ?? null, groups, paused_until: r?.paused_until ?? 0, line_start: r?.line_start ?? null };
}

/** Numéro de la ligne WhatsApp (= le propriétaire), normalisé ; "" si absent ou invalide (échec fermé). */
export async function getLinePhone(db: D1Like): Promise<string> {
    const r = await db.prepare("SELECT phone FROM wa_state WHERE id=1").first<{ phone: string | null }>();
    return normalizePhone(r?.phone ?? "");
}

export async function saveState(db: D1Like, p: { status: string; qr?: string | null; phone?: string | null; groups?: WaGroup[] }): Promise<void> {
    await db.prepare(
        `UPDATE wa_state SET status=?, qr=?, phone=COALESCE(?, phone), groups=COALESCE(?, groups), updated_at=? WHERE id=1`
    ).bind(p.status, p.qr ?? null, p.phone ?? null, p.groups ? JSON.stringify(p.groups) : null, new Date().toISOString()).run();
}

export async function getSession(db: D1Like): Promise<string | null> {
    return (await db.prepare("SELECT session FROM wa_state WHERE id=1").first<{ session: string | null }>())?.session ?? null;
}

export async function putSession(db: D1Like, sealed: string): Promise<void> {
    await db.prepare("UPDATE wa_state SET session=? WHERE id=1").bind(sealed).run();
}

/** Re-pairing after a WhatsApp logout: forget the session and numbers, keep line_start and paused_until. */
export async function resetLine(db: D1Like): Promise<void> {
    await db.prepare("UPDATE wa_state SET status='idle', qr=NULL, phone=NULL, session=NULL WHERE id=1").run();
}

export async function getGroup(db: D1Like): Promise<WaGroup | null> {
    return await db.prepare("SELECT jid, name FROM wa_group WHERE id=1").first<WaGroup>();
}

export async function setGroup(db: D1Like, jid: string, name: string): Promise<void> {
    await db.prepare("INSERT INTO wa_group(id, jid, name) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET jid=excluded.jid, name=excluded.name").bind(jid, name).run();
}

export async function listMembers(db: D1Like): Promise<WaMember[]> {
    return (await db.prepare("SELECT phone, name, level FROM wa_member ORDER BY name").all<WaMember>()).results;
}

export async function addMember(db: D1Like, m: WaMember): Promise<void> {
    const phone = normalizePhone(m.phone);
    if (!phone) throw new Error("Numéro invalide");
    await db.prepare(
        "INSERT INTO wa_member(phone, name, level) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET name=excluded.name, level=excluded.level"
    ).bind(phone, m.name, m.level).run();
}

export async function removeMember(db: D1Like, phone: string): Promise<void> {
    await db.prepare("DELETE FROM wa_member WHERE phone=?").bind(normalizePhone(phone)).run();
}

export async function memberByPhone(db: D1Like, phone: string): Promise<WaMember | null> {
    const p = normalizePhone(phone);
    if (!p) return null;
    return await db.prepare("SELECT phone, name, level FROM wa_member WHERE phone=?").bind(p).first<WaMember>();
}

export async function recordInbox(db: D1Like, m: { waId: string; groupJid: string; phone: string; text: string }, now: number): Promise<number | null> {
    const r = await db.prepare(
        "INSERT OR IGNORE INTO wa_inbox(wa_id, group_jid, phone, text, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id"
    ).bind(m.waId, m.groupJid, m.phone, m.text, now).first<{ id: number }>();
    return r?.id ?? null;
}

export async function enqueue(db: D1Like, groupJid: string, text: string, now: number): Promise<number> {
    const r = await db.prepare("INSERT INTO wa_outbox(group_jid, text, created_at) VALUES (?, ?, ?) RETURNING id").bind(groupJid, text, now).first<{ id: number }>();
    return r!.id;
}

export async function sentLast24h(db: D1Like, now: number): Promise<number> {
    const r = await db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE status='sent' AND sent_at > ?").bind(now - DAY).first<{ n: number }>();
    return r?.n ?? 0;
}

export async function claimOutbox(db: D1Like, now: number, limit = 5, max = 0): Promise<WaOut[]> {
    await db.prepare("UPDATE wa_outbox SET status='failed', error='abandonné' WHERE status='sending' AND claimed_at < ? AND tries >= ?")
        .bind(now - STALE, MAX_RETAKE_TRIES).run();
    const st = await getState(db);
    if (now < st.paused_until) return [];
    // max <= 0 ou non fini : aucun plafond quotidien (WA_DAILY_MAX > 0 = interrupteur de secours).
    let n = limit;
    if (Number.isFinite(max) && max > 0) {
        const lineDays = st.line_start ? Math.max(0, Math.floor((now - Date.parse(st.line_start)) / DAY)) : 0;
        n = Math.min(limit, dailyCap(lineDays, max) - (await sentLast24h(db, now)));
    }
    if (n <= 0) return [];
    const { results } = await db.prepare(
        `SELECT id FROM wa_outbox WHERE status='queued' OR (status='sending' AND claimed_at < ? AND tries < ?) ORDER BY id LIMIT ?`
    ).bind(now - STALE, MAX_RETAKE_TRIES, n).all<{ id: number }>();
    if (!results.length) return [];
    const ids = results.map(r => r.id);
    const ph = ids.map(() => "?").join(",");
    await db.prepare(
        `UPDATE wa_outbox SET status='sending', claimed_at=?, tries=tries+1
         WHERE id IN (${ph}) AND (status='queued' OR (status='sending' AND claimed_at < ? AND tries < ?))`
    ).bind(now, ...ids, now - STALE, MAX_RETAKE_TRIES).run();
    const out = await db.prepare(
        `SELECT id, group_jid, text FROM wa_outbox WHERE id IN (${ph}) AND status='sending' AND claimed_at=? ORDER BY id`
    ).bind(...ids, now).all<WaOut>();
    return out.results;
}

export async function markSent(db: D1Like, id: number, ok: boolean, now: number, error?: string): Promise<void> {
    if (ok) {
        await db.prepare("UPDATE wa_outbox SET status='sent', sent_at=?, error=NULL WHERE id=? AND status='sending'").bind(now, id).run();
        await db.prepare("UPDATE wa_state SET line_start=? WHERE id=1 AND line_start IS NULL").bind(new Date(now).toISOString().slice(0, 10)).run();
        return;
    }
    await db.prepare(
        "UPDATE wa_outbox SET status=CASE WHEN tries >= ? THEN 'failed' ELSE 'queued' END, error=? WHERE id=? AND status='sending'"
    ).bind(MAX_TRIES, error ?? null, id).run();
}

export async function pauseFor(db: D1Like, hours: number, now: number): Promise<void> {
    await db.prepare("UPDATE wa_state SET paused_until=? WHERE id=1").bind(now + hours * 3_600_000).run();
}

export async function purgeInbox(db: D1Like, now: number, days = 90): Promise<void> {
    await db.prepare("DELETE FROM wa_inbox WHERE created_at < ?").bind(now - days * DAY).run();
}

// Groupes activés en plus du groupe principal (annonces et rappels vont au principal ; Jarvis répond aux membres dans tous).
const EXTRA = "CREATE TABLE IF NOT EXISTS wa_group_extra (jid TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '')";
export async function listExtraGroups(db: D1Like): Promise<WaGroup[]> {
    await db.prepare(EXTRA).run();
    return (await db.prepare("SELECT jid, name FROM wa_group_extra ORDER BY name").all<WaGroup>()).results;
}
export async function addExtraGroup(db: D1Like, jid: string, name: string): Promise<void> {
    await db.prepare(EXTRA).run();
    await db.prepare("INSERT INTO wa_group_extra(jid, name) VALUES (?, ?) ON CONFLICT(jid) DO UPDATE SET name=excluded.name").bind(jid, name).run();
}
export async function removeExtraGroup(db: D1Like, jid: string): Promise<void> {
    await db.prepare(EXTRA).run();
    await db.prepare("DELETE FROM wa_group_extra WHERE jid=?").bind(jid).run();
}
/** Groupe principal ou groupe activé en plus. */
export async function isActiveGroup(db: D1Like, jid: string | undefined): Promise<boolean> {
    if (!jid) return false;
    if ((await getGroup(db))?.jid === jid) return true;
    await db.prepare(EXTRA).run();
    return !!(await db.prepare("SELECT 1 AS x FROM wa_group_extra WHERE jid=?").bind(jid).first());
}
