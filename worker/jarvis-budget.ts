// Gouvernance financière de Jarvis : plafonds par commande / jour / semaine / mois, réservation ATOMIQUE avant l'appel,
// régularisation sur le coût réel, historique (modèle, utilisateur), alertes 50/75/90/100 %, mode économique.
import type { D1Like } from "./gallery-d1";

export type BudgetEnv = { JARVIS_BUDGET_USD?: string; JARVIS_DAILY_USD?: string; JARVIS_WEEKLY_USD?: string; JARVIS_MONTHLY_USD?: string; JARVIS_ECO_MODEL?: string; JARVIS_ALERTS?: string };
export const PERIODS = ["day", "week", "month"] as const;
type Period = (typeof PERIODS)[number];
const LABEL: Record<Period, string> = { day: "du jour", week: "de la semaine (7 jours glissants)", month: "du mois" };
const DEFAULT_ECO = "anthropic/claude-haiku-5.5";

const cap = (v: string | undefined, d: number): number | undefined => { const n = v === undefined ? d : Number(v); return n > 0 ? n : undefined; };
/** undefined = illimité (valeur 0). */
export const caps = (e: BudgetEnv) => ({ command: cap(e.JARVIS_BUDGET_USD, 1), day: cap(e.JARVIS_DAILY_USD, 5), week: cap(e.JARVIS_WEEKLY_USD, 20), month: cap(e.JARVIS_MONTHLY_USD, 50) });
export const ecoModel = (e: BudgetEnv) => e.JARVIS_ECO_MODEL || DEFAULT_ECO;
const thresholds = (e: BudgetEnv): number[] => (e.JARVIS_ALERTS ?? "50,75,90,100").split(",").map(Number).filter(n => n > 0).sort((a, b) => a - b);

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca" });
const dayOf = (ms: number) => dayFmt.format(ms);
const ready = new WeakSet<object>();
async function ensure(db: D1Like): Promise<void> {
    if (ready.has(db)) return;
    await db.prepare("CREATE TABLE IF NOT EXISTS jv_spend (day TEXT PRIMARY KEY, usd REAL NOT NULL DEFAULT 0)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS jv_cost (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, phone TEXT NOT NULL, chat TEXT NOT NULL, usd REAL NOT NULL, estimated INTEGER NOT NULL DEFAULT 0, project TEXT NOT NULL DEFAULT '')").run();
    try { await db.prepare("ALTER TABLE jv_cost ADD COLUMN project TEXT NOT NULL DEFAULT ''").run(); } catch { /* colonne déjà là */ }
    await db.prepare("CREATE TABLE IF NOT EXISTS jv_alert (key TEXT NOT NULL, pct INTEGER NOT NULL, PRIMARY KEY (key, pct))").run();
    ready.add(db);
}

const starts = (now: number) => ({ day: dayOf(now), week: dayOf(now - 6 * 86_400_000), month: dayOf(now).slice(0, 8) + "01" });
async function sums(db: D1Like, now: number): Promise<Record<Period, number>> {
    await ensure(db);
    const s = starts(now);
    const q = async (from: string) => (await db.prepare("SELECT COALESCE(SUM(usd),0) AS n FROM jv_spend WHERE day >= ? AND day <= ?").bind(from, s.day).first<{ n: number }>())?.n ?? 0;
    return { day: await q(s.day), week: await q(s.week), month: await q(s.month) };
}

export type Plan = { budget: number | undefined; reserved: number; eco: boolean };
/** Réserve atomiquement ce dont la tranche a besoin ; null = un plafond est épuisé. `already` = déjà dépensé par cette commande. */
export async function reserve(env: BudgetEnv, db: D1Like, already: number, now: number): Promise<Plan | null> {
    const c = caps(env), BIG = 1e12;
    if (c.day === undefined && c.week === undefined && c.month === undefined) return { budget: c.command, reserved: 0, eco: false };
    await ensure(db);
    const s = starts(now);
    for (let k = 0; k < 4; k++) {
        const u = await sums(db, now);
        const left = Math.min(c.day === undefined ? BIG : c.day - u.day, c.week === undefined ? BIG : c.week - u.week, c.month === undefined ? BIG : c.month - u.month);
        const want = c.command === undefined ? BIG : c.command - already;
        const r = Math.min(want, left);
        if (!(r > 1e-6)) return null;
        const eco = PERIODS.some(p => c[p] !== undefined && u[p] / c[p]! >= 0.9);
        await db.prepare("INSERT OR IGNORE INTO jv_spend(day, usd) VALUES (?, 0)").bind(s.day).run();
        // Une seule instruction : les trois plafonds sont revérifiés au moment de l'écriture (deux commandes simultanées ne dépassent jamais).
        const ok = await db.prepare("UPDATE jv_spend SET usd = usd + ?1 WHERE day = ?2 AND usd + ?1 <= ?3 AND (SELECT SUM(usd) FROM jv_spend WHERE day >= ?4 AND day <= ?2) + ?1 <= ?5 AND (SELECT SUM(usd) FROM jv_spend WHERE day >= ?6 AND day <= ?2) + ?1 <= ?7 RETURNING usd")
            .bind(r, s.day, c.day ?? BIG, s.week, c.week ?? BIG, s.month, c.month ?? BIG).first();
        if (ok) return { budget: c.command === undefined ? already + r : Math.min(c.command, already + r), reserved: r, eco };
    }
    return null;
}

/** Régularise la réservation sur le coût réel, journalise, et renvoie les alertes de seuil franchies (texte à envoyer au propriétaire). */
export async function settle(env: BudgetEnv, db: D1Like, p: { plan: Plan; actual: number; model: string; phone: string; chat: string; estimated: boolean; project?: string }, now: number): Promise<string[]> {
    await ensure(db);
    const delta = p.actual - p.plan.reserved;
    if (p.plan.reserved > 0 && delta !== 0) await db.prepare("UPDATE jv_spend SET usd = MAX(0, usd + ?) WHERE day = ?").bind(delta, dayOf(now)).run();
    else if (p.plan.reserved === 0 && p.actual > 0) await db.prepare("INSERT INTO jv_spend(day, usd) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET usd = usd + excluded.usd").bind(dayOf(now), p.actual).run();
    if (p.actual > 0) await db.prepare("INSERT INTO jv_cost(ts, day, model, phone, chat, usd, estimated, project) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(now, dayOf(now), p.model || "?", p.phone, p.chat, p.actual, p.estimated ? 1 : 0, p.project ?? "").run();
    return alerts(env, db, now);
}

async function alerts(env: BudgetEnv, db: D1Like, now: number): Promise<string[]> {
    const c = caps(env), u = await sums(db, now), s = starts(now), out: string[] = [];
    for (const per of PERIODS) {
        const limit = c[per];
        if (limit === undefined) continue;
        const pct = (u[per] / limit) * 100, id = per === "day" ? s.day : per === "week" ? s.week : s.month;
        let top = 0;
        for (const t of thresholds(env).filter(t => pct >= t)) {
            // Tous les seuils franchis sont marqués envoyés ; seul le plus haut donne un message (pas de rafale).
            if (await db.prepare("INSERT OR IGNORE INTO jv_alert(key, pct) VALUES (?, ?) RETURNING pct").bind(`${per}:${id}`, t).first()) top = t;
        }
        if (top) out.push(`💸 Budget ${LABEL[per]} : ${top} % atteint (${u[per].toFixed(2)} $ sur ${limit} $).${top >= 100 ? " Les appels au modèle sont bloqués jusqu'à la prochaine période." : top >= 90 ? " Je passe au modèle économique." : ""}`);
    }
    return out;
}

/** Pourquoi c'est bloqué (période épuisée la plus courte). */
export async function blockedMessage(env: BudgetEnv, db: D1Like, now: number): Promise<string> {
    const c = caps(env), u = await sums(db, now);
    const per = PERIODS.find(p => c[p] !== undefined && u[p] >= c[p]!) ?? "day";
    return `Plafond ${per === "day" ? "quotidien" : per === "week" ? "hebdomadaire" : "mensuel"} de ${c[per]} $ atteint : je ne fais plus d'appel au modèle ${per === "day" ? "aujourd'hui (réinitialisé à minuit, heure de Casablanca)" : per === "week" ? "avant la fin des 7 jours glissants" : "ce mois-ci"}.`;
}

/** Lecture pour Jarvis / le futur tableau de bord : dépenses, plafonds, répartition 30 jours par modèle et par personne. */
export async function budgetStatus(env: BudgetEnv, db: D1Like, now: number): Promise<string> {
    const c = caps(env), u = await sums(db, now), from = dayOf(now - 29 * 86_400_000);
    const grp = async (col: string) => (await db.prepare(`SELECT ${col} AS k, ROUND(SUM(usd), 4) AS usd, COUNT(*) AS n, SUM(estimated) AS est FROM jv_cost WHERE day >= ? GROUP BY ${col} ORDER BY usd DESC LIMIT 10`).bind(from).all<any>()).results;
    const line = (p: Period) => `${LABEL[p]} : ${u[p].toFixed(2)} $ / ${c[p] ?? "illimité"}${c[p] ? ` (${Math.round((u[p] / c[p]!) * 100)} %)` : ""}`;
    return [`Par commande : ${c.command ?? "illimité"} $`, ...PERIODS.map(line), `Modèle économique (≥ 90 %) : ${ecoModel(env)}`,
        "30 jours par modèle : " + (JSON.stringify(await grp("model"))), "30 jours par projet : " + JSON.stringify(await grp("project")), "30 jours par personne : " + JSON.stringify(await grp("phone"))].join("\n");
}
