// Admin de la gestion de projet : GET /api/pm-admin (notes, tâches, événements, rappels), POST {action}.
// Réservé aux admin / super_admin non démo. Dates reçues en "YYYY-MM-DDTHH:mm" (heure du Maroc).
import type { Env } from "./index";
import { defaultAuth, isAdmin, type Auth } from "./admin-auth";
import { casablancaToMs } from "./pm-time";
import * as store from "./pm-store";

const DAY = 86_400_000;
class BadRequest extends Error {}

const isStr = (v: unknown): v is string => typeof v === "string";
const reqDate = (v: unknown): number => {
    const ms = isStr(v) ? casablancaToMs(v) : null;
    if (ms === null) throw new BadRequest("Date invalide");
    return ms;
};
const optDate = (v: unknown): number | null => (v == null || v === "" ? null : reqDate(v));
const id = (v: unknown): number => {
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new BadRequest("Identifiant invalide");
    return v;
};
const VALIDATION = new Set(["Texte invalide", "Date invalide", "Statut invalide"]);

export async function handlePmAdminRequest(request: Request, env: Env, cors: Record<string, string>, auth: Auth = defaultAuth): Promise<Response | null> {
    if (new URL(request.url).pathname !== "/api/pm-admin") return null;
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

    const user = await auth(request, env);
    if (!user || !isAdmin(user)) return json({ error: "Réservé aux administrateurs" }, 403);
    if (!env.DB) return json({ error: "D1 non configuré" }, 503);
    const db = env.DB;
    const now = Date.now();
    const actor = `admin:${user.id ?? user.email ?? "inconnu"}`;
    let what: string = request.method;

    try {
        if (request.method === "GET") {
            return json({
                notes: await store.listNotes(db),
                tasks: await store.listTasks(db),
                events: await store.listEvents(db, now - DAY),
                reminders: await store.listReminders(db),
            });
        }
        if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

        let b: Record<string, unknown>;
        try {
            const parsed = await request.json();
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Requête invalide" }, 400);
            b = parsed as Record<string, unknown>;
        } catch { return json({ error: "JSON invalide" }, 400); }

        if (isStr(b.action)) what = b.action;
        switch (b.action) {
            case "note:add": await store.addNote(db, b.text as string, actor, now); break;
            case "note:delete": await store.deleteNote(db, id(b.id), actor); break;
            case "task:add":
                await store.addTask(db, { title: b.title as string, assignee: b.assignee as string, due_at: optDate(b.due) }, now, actor);
                break;
            case "task:status":
                if (b.status !== "open" && b.status !== "done") throw new BadRequest("Statut invalide");
                await store.setTaskStatus(db, id(b.id), b.status, actor);
                break;
            case "task:delete": await store.deleteTask(db, id(b.id), actor); break;
            case "event:add":
                await store.addEvent(db, { title: b.title as string, starts_at: reqDate(b.starts), ends_at: optDate(b.ends), notes: b.notes as string }, now, actor);
                break;
            case "event:delete": await store.deleteEvent(db, id(b.id), actor); break;
            case "reminder:add": await store.addReminder(db, { text: b.text as string, due_at: reqDate(b.due) }, now, actor); break;
            case "reminder:cancel": await store.cancelReminder(db, id(b.id), actor); break;
            default: return json({ error: "Action inconnue" }, 400);
        }
        return json({ ok: true });
    } catch (e) {
        if (e instanceof BadRequest || (e instanceof Error && VALIDATION.has(e.message))) return json({ error: (e as Error).message }, 400);
        console.error("[pm-admin] failed", what, e);
        return json({ error: "Erreur serveur" }, 500);
    }
}
