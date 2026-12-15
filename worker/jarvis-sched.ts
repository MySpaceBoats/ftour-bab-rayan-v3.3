// Tâches planifiées et veille proactive de Jarvis : un prompt relancé à intervalle ou à heure fixe (Casablanca), avec ses outils en lecture.
// « watch » : la réponse « RAS » n'est pas envoyée, seule une alerte l'est. Création et annulation passent par propose_action + « oui ».
import type { D1Like } from "./gallery-d1";
import { casablancaToMs } from "./pm-time";

export const MAX_ACTIVE = 20;
const DAY = 86_400_000, TZ = "Africa/Casablanca";
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }), dowFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" });

export type Spec = { every_min?: number; daily?: string; days?: string[] };
export type Sched = { id: number; chat: string; phone: string; name: string; prompt: string; every_min: number | null; daily: string | null; days: string | null; watch: number; next_at: number; last_at: number | null };

export const ensureSched = (db: D1Like) => db.prepare("CREATE TABLE IF NOT EXISTS jv_sched (id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, phone TEXT NOT NULL, name TEXT NOT NULL, prompt TEXT NOT NULL, every_min INTEGER, daily TEXT, days TEXT, watch INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_at INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)").run();

/** Prochaine échéance strictement après `from` ; null si la spec est invalide. */
export function nextAt(s: Spec, from: number): number | null {
    if (s.every_min !== undefined) return Number.isInteger(s.every_min) && s.every_min >= 5 && s.every_min <= 10080 ? from + s.every_min * 60_000 : null;
    if (!s.daily || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.daily)) return null;
    const days = s.days?.length ? s.days.map(d => d.toLowerCase()) : null;
    if (days && !days.every(d => (DAYS as readonly string[]).includes(d))) return null;
    for (let k = 0; k <= 8; k++) {
        const t = new Date(from + k * DAY), ms = casablancaToMs(`${dateFmt.format(t)}T${s.daily}`);
        if (ms !== null && ms > from && (!days || days.includes(dowFmt.format(t).toLowerCase()))) return ms;
    }
    return null;
}

/** Valide la charge d'une action sched_add ; renvoie la charge nettoyée ou un message d'erreur. */
export function parseSched(o: Record<string, unknown> | null): { prompt: string; watch: boolean } & Spec | string {
    if (!o || typeof o.prompt !== "string" || !o.prompt.trim() || o.prompt.length > 1500 || /#+mrjar|hey\s+jarvis/i.test(o.prompt)) return "prompt : 1 à 1500 caractères, sans le tag #mrjar";
    const spec: Spec = o.every_min !== undefined ? { every_min: o.every_min as number } : { daily: o.daily as string, ...(Array.isArray(o.days) && o.days.length ? { days: o.days.map(String) } : {}) };
    if (o.every_min !== undefined && o.daily !== undefined) return "every_min ou daily, pas les deux";
    if (nextAt(spec, Date.now()) === null) return "fréquence : every_min (5 à 10080) ou daily « HH:MM » (+ days : mon…sun)";
    return { prompt: o.prompt.trim(), watch: o.watch === true, ...spec };
}

export async function addSched(db: D1Like, p: { chat: string; phone: string; name: string; prompt: string; watch: boolean } & Spec, now: number): Promise<number> {
    await ensureSched(db);
    const n = (await db.prepare("SELECT COUNT(*) AS n FROM jv_sched WHERE active=1").first<{ n: number }>())?.n ?? 0;
    if (n >= MAX_ACTIVE) throw new Error(`${MAX_ACTIVE} tâches actives au maximum : annule-en une (sched_cancel)`);
    const spec: Spec = p.every_min !== undefined ? { every_min: p.every_min } : { daily: p.daily, days: p.days };
    const r = await db.prepare("INSERT INTO jv_sched(chat, phone, name, prompt, every_min, daily, days, watch, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .bind(p.chat, p.phone, p.name, p.prompt, p.every_min ?? null, p.daily ?? null, p.days?.length ? p.days.join(",") : null, p.watch ? 1 : 0, nextAt(spec, now)!, now).first<{ id: number }>();
    return r!.id;
}

export async function cancelSched(db: D1Like, id: number): Promise<boolean> {
    await ensureSched(db);
    return (await db.prepare("UPDATE jv_sched SET active=0 WHERE id=? AND active=1 RETURNING id").bind(id).first()) !== null;
}

const when = (s: Pick<Sched, "every_min" | "daily" | "days">) => s.every_min ? `toutes les ${s.every_min} min` : `chaque jour à ${s.daily}${s.days ? " (" + s.days + ")" : ""}`;
export const describeSched = (p: { every_min?: unknown; daily?: unknown; days?: unknown }) => when({ every_min: (p.every_min as number) ?? null, daily: (p.daily as string) ?? null, days: Array.isArray(p.days) && p.days.length ? p.days.join(",") : null });

export async function listSched(db: D1Like): Promise<string> {
    await ensureSched(db);
    const rows = (await db.prepare("SELECT id, prompt, every_min, daily, days, watch, name FROM jv_sched WHERE active=1 ORDER BY id").all<any>()).results;
    return rows.length ? rows.map(r => `#${r.id} · ${when(r)} · ${r.watch ? "veille" : "tâche"} · par ${r.name} : ${String(r.prompt).slice(0, 200)}`).join("\n") : "Aucune tâche planifiée.";
}

/** Tâches échues (les plus anciennes d'abord) ; leur prochaine échéance est posée AVANT l'exécution (jamais deux fois la même). */
export async function claimDue(db: D1Like, now: number, max: number): Promise<Sched[]> {
    await ensureSched(db);
    const rows = (await db.prepare("SELECT id, chat, phone, name, prompt, every_min, daily, days, watch, next_at, last_at FROM jv_sched WHERE active=1 AND next_at<=? ORDER BY next_at LIMIT ?").bind(now, max).all<Sched>()).results;
    for (const r of rows) {
        const nx = nextAt({ ...(r.every_min ? { every_min: r.every_min } : { daily: r.daily ?? undefined }), days: r.days?.split(",") }, now);
        if (nx === null) await db.prepare("UPDATE jv_sched SET active=0 WHERE id=?").bind(r.id).run();
        else await db.prepare("UPDATE jv_sched SET next_at=?, last_at=? WHERE id=?").bind(nx, now, r.id).run();
    }
    return rows;
}
