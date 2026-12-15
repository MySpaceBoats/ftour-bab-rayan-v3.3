// Admin du module WhatsApp : GET /api/wa-admin (état, groupe, membres), POST {action} (group, member:add, member:remove, pause, test, reconnect, resync-contacts, reset).
// Réservé aux admin / super_admin non démo. Aucune réponse ne contient la session ni un secret.
import type { Env } from "./index";
import { defaultAuth, isAdmin, type Auth } from "./admin-auth";
import { normalizePhone } from "./wa-core";
import * as store from "./wa-store";
import { listActions } from "./jarvis-actions";
import { historySummary } from "./wa-history";
import { restartWaAgent } from "./wa-container";
import { requestResync } from "./wa-contacts";


const isStr = (v: unknown): v is string => typeof v === "string";

export async function handleWaAdminRequest(request: Request, env: Env, cors: Record<string, string>, auth: Auth = defaultAuth): Promise<Response | null> {
    if (new URL(request.url).pathname !== "/api/wa-admin") return null;
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

    const user = await auth(request, env);
    if (!user || !isAdmin(user)) return json({ error: "Réservé aux administrateurs" }, 403);
    if (!env.DB) return json({ error: "D1 non configuré" }, 503);
    const db = env.DB;
    const now = Date.now();

    if (request.method === "GET") {
        // D1 sans jarvis.sql : le journal est vide, la page admin reste utilisable.
        let actions: unknown[] = [];
        try {
            // Journal en lecture seule : jamais le payload ni le résultat complet.
            actions = (await listActions(db)).map(({ id, kind, summary, status, author_phone, author_level, created_at, expires_at, executed_at }) =>
                ({ id, kind, summary, status, author_phone, author_level, created_at, expires_at, executed_at }));
        } catch (e) { console.error("wa-admin: journal des actions indisponible", e); }
        // D1 sans wa-history.sql : pas d'historique, la page reste utilisable. Comptes et dates uniquement.
        let history: Awaited<ReturnType<typeof historySummary>> = [];
        try { history = await historySummary(db); } catch (e) { console.error("wa-admin: historique indisponible", e); }
        const st = await store.getState(db);
        return json({
            state: { status: st.status, qr: st.qr, phone: st.phone, groups: st.groups, pausedUntil: st.paused_until },
            group: await store.getGroup(db),
            extraGroups: await store.listExtraGroups(db).catch(() => []),
            members: await store.listMembers(db),
            sentToday: await store.sentLast24h(db, now),
            actions,
            history,
        });
    }
    if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

    let b: Record<string, unknown>;
    try {
        const parsed = await request.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Requête invalide" }, 400);
        b = parsed as Record<string, unknown>;
    } catch { return json({ error: "JSON invalide" }, 400); }

    const name = isStr(b.name) ? b.name.trim() : "";
    try {
        switch (b.action) {
            case "group": {
                if (!isStr(b.jid) || !b.jid || !name || name.length > 80) return json({ error: "Groupe invalide" }, 400);
                const st = await store.getState(db);
                if (!st.groups.some(g => g.jid === b.jid)) return json({ error: "Groupe inconnu" }, 400);
                await store.setGroup(db, b.jid, name);
                return json({ ok: true });
            }
            case "group:add":
            case "group:remove": {
                if (!isStr(b.jid) || !b.jid.endsWith("@g.us")) return json({ error: "Groupe invalide" }, 400);
                if (b.action === "group:remove") { await store.removeExtraGroup(db, b.jid); return json({ ok: true }); }
                const st = await store.getState(db);
                if (!st.groups.some(g => g.jid === b.jid)) return json({ error: "Groupe inconnu" }, 400);
                if (!name || name.length > 80) return json({ error: "Nom invalide" }, 400);
                await store.addExtraGroup(db, b.jid, name);
                return json({ ok: true });
            }
            case "member:add": {
                const phone = isStr(b.phone) ? normalizePhone(b.phone) : "";
                if (!phone) return json({ error: "Numéro invalide" }, 400);
                if (!name || name.length > 80) return json({ error: "Nom invalide" }, 400);
                if (b.level !== "member" && b.level !== "admin") return json({ error: "Niveau invalide" }, 400);
                await store.addMember(db, { phone, name, level: b.level });
                return json({ ok: true });
            }
            case "member:remove": {
                const phone = isStr(b.phone) ? normalizePhone(b.phone) : "";
                if (!phone) return json({ error: "Numéro invalide" }, 400);
                await store.removeMember(db, phone);
                return json({ ok: true });
            }
            case "pause": {
                if (typeof b.hours !== "number" || !Number.isInteger(b.hours) || b.hours < 0 || b.hours > 72) return json({ error: "Durée invalide (0 à 72 h)" }, 400);
                await store.pauseFor(db, b.hours, now);
                return json({ ok: true });
            }
            case "test": {
                const group = await store.getGroup(db);
                if (!group) return json({ error: "Aucun groupe activé" }, 400);
                await store.enqueue(db, group.jid, "Jarvis est connecté.", now);
                return json({ ok: true });
            }
            case "reconnect": {
                if ((await restartWaAgent(env)) === "skipped") return json({ error: "Conteneur non configuré" }, 400);
                return json({ ok: true });
            }
            case "resync-contacts": {
                await requestResync(db, now);
                return json({ ok: true });
            }
            case "reset": {
                await store.resetLine(db);
                return json({ ok: true });
            }
            default:
                return json({ error: "Action inconnue" }, 400);
        }
    } catch {
        return json({ error: "Erreur serveur" }, 500);
    }
}
