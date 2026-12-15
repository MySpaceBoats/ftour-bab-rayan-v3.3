import type { D1Like } from "./gallery-d1";

export type PmNote = { id: number; text: string; author: string; created_at: number };
export type PmTask = { id: number; title: string; assignee: string; due_at: number | null; status: "open" | "done"; created_at: number };
export type PmEvent = { id: number; title: string; starts_at: number; ends_at: number | null; notes: string; created_at: number };
export type PmReminder = { id: number; text: string; due_at: number; status: "pending" | "sent" | "cancelled"; created_at: number; sent_at: number | null };

const MAX_TEXT = 1000;

function text(v: unknown): string {
    const s = typeof v === "string" ? v.trim() : "";
    if (!s || s.length > MAX_TEXT) throw new Error("Texte invalide");
    return s;
}
function optText(v: unknown): string {
    return v == null || v === "" ? "" : text(v);
}
function date(v: unknown): number {
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new Error("Date invalide");
    return v;
}
function optDate(v: unknown): number | null {
    return v == null ? null : date(v);
}

export async function audit(db: D1Like, actor: string, action: string, ref: string, now: number): Promise<void> {
    await db.prepare("INSERT INTO pm_audit(actor, action, ref, at) VALUES (?, ?, ?, ?)").bind(actor, action, ref, now).run();
}

/** Run a write with RETURNING id; audit only if a row was actually affected. */
async function auditedWrite(db: D1Like, sql: string, params: unknown[], actor: string, action: string, id: number): Promise<boolean> {
    const r = await db.prepare(`${sql} RETURNING id`).bind(...params).first<{ id: number }>();
    if (r) await audit(db, actor, action, String(id), Date.now());
    return !!r;
}

// --- notes ---
export async function addNote(db: D1Like, noteText: string, author: string, now: number): Promise<number> {
    const t = text(noteText);
    const r = await db.prepare("INSERT INTO pm_notes(text, author, created_at) VALUES (?, ?, ?) RETURNING id").bind(t, author, now).first<{ id: number }>();
    await audit(db, author, "note.add", String(r!.id), now);
    return r!.id;
}
export async function listNotes(db: D1Like, limit = 50): Promise<PmNote[]> {
    return (await db.prepare("SELECT id, text, author, created_at FROM pm_notes ORDER BY id DESC LIMIT ?").bind(limit).all<PmNote>()).results;
}
export async function deleteNote(db: D1Like, id: number, actor = "inconnu"): Promise<void> {
    await auditedWrite(db, "DELETE FROM pm_notes WHERE id=?", [id], actor, "note.delete", id);
}

// --- tasks ---
export async function addTask(db: D1Like, t: { title: string; assignee?: string; due_at?: number | null }, now: number, actor = "inconnu"): Promise<number> {
    const title = text(t.title);
    const assignee = optText(t.assignee);
    const due = optDate(t.due_at);
    const r = await db.prepare("INSERT INTO pm_tasks(title, assignee, due_at, created_at) VALUES (?, ?, ?, ?) RETURNING id")
        .bind(title, assignee, due, now).first<{ id: number }>();
    await audit(db, actor, "task.add", String(r!.id), now);
    return r!.id;
}
export async function setTaskStatus(db: D1Like, id: number, status: "open" | "done", actor = "inconnu"): Promise<boolean> {
    if (status !== "open" && status !== "done") throw new Error("Statut invalide");
    return auditedWrite(db, "UPDATE pm_tasks SET status=? WHERE id=?", [status, id], actor, `task.${status}`, id);
}
export async function listTasks(db: D1Like, status?: "open" | "done"): Promise<PmTask[]> {
    const cols = "SELECT id, title, assignee, due_at, status, created_at FROM pm_tasks";
    const q = status
        ? db.prepare(`${cols} WHERE status=? ORDER BY (due_at IS NULL), due_at, id`).bind(status)
        : db.prepare(`${cols} ORDER BY (due_at IS NULL), due_at, id`);
    return (await q.all<PmTask>()).results;
}
export async function deleteTask(db: D1Like, id: number, actor = "inconnu"): Promise<void> {
    await auditedWrite(db, "DELETE FROM pm_tasks WHERE id=?", [id], actor, "task.delete", id);
}

// --- events ---
export async function addEvent(db: D1Like, e: { title: string; starts_at: number; ends_at?: number | null; notes?: string }, now: number, actor = "inconnu"): Promise<number> {
    const title = text(e.title);
    const starts = date(e.starts_at);
    const ends = optDate(e.ends_at);
    const notes = optText(e.notes);
    const r = await db.prepare("INSERT INTO pm_events(title, starts_at, ends_at, notes, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id")
        .bind(title, starts, ends, notes, now).first<{ id: number }>();
    await audit(db, actor, "event.add", String(r!.id), now);
    return r!.id;
}
export async function listEvents(db: D1Like, fromMs: number): Promise<PmEvent[]> {
    return (await db.prepare("SELECT id, title, starts_at, ends_at, notes, created_at FROM pm_events WHERE COALESCE(ends_at, starts_at) >= ? ORDER BY starts_at, id")
        .bind(fromMs).all<PmEvent>()).results;
}
export async function deleteEvent(db: D1Like, id: number, actor = "inconnu"): Promise<void> {
    await auditedWrite(db, "DELETE FROM pm_events WHERE id=?", [id], actor, "event.delete", id);
}

// --- reminders ---
export async function addReminder(db: D1Like, r: { text: string; due_at: number }, now: number, actor = "inconnu"): Promise<number> {
    const t = text(r.text);
    const due = date(r.due_at);
    const row = await db.prepare("INSERT INTO pm_reminders(text, due_at, created_at) VALUES (?, ?, ?) RETURNING id").bind(t, due, now).first<{ id: number }>();
    await audit(db, actor, "reminder.add", String(row!.id), now);
    return row!.id;
}
export async function listReminders(db: D1Like, status?: PmReminder["status"], limit?: number): Promise<PmReminder[]> {
    const cols = "SELECT id, text, due_at, status, created_at, sent_at FROM pm_reminders";
    if (status === undefined && limit === undefined) return (await db.prepare(`${cols} ORDER BY due_at, id`).all<PmReminder>()).results;
    const st = status === "sent" || status === "cancelled" ? status : "pending";
    return (await db.prepare(`${cols} WHERE status=? ORDER BY due_at, id LIMIT ?`).bind(st, limit ?? 50).all<PmReminder>()).results;
}
export async function cancelReminder(db: D1Like, id: number, actor = "inconnu"): Promise<boolean> {
    return auditedWrite(db, "UPDATE pm_reminders SET status='cancelled' WHERE id=? AND status='pending'", [id], actor, "reminder.cancel", id);
}
