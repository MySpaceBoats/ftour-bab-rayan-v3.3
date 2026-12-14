// Formatage des dates en heure du Maroc (Africa/Casablanca), sans dépendance au worker.
const TZ = "Africa/Casablanca";

const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const display = new Intl.DateTimeFormat("fr-FR", {
    timeZone: TZ, weekday: "short", day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function wall(ms: number) {
    const p: Record<string, string> = {};
    for (const x of parts.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = x.value;
    return p;
}

const dayKey = (ms: number) => { const w = wall(ms); return `${w.year}-${w.month}-${w.day}`; };
const hhmm = (ms: number) => { const w = wall(ms); return `${w.hour}:${w.minute}`; };

export const fmtDateTime = (ms: number): string => display.format(new Date(ms));

/** Epoch ms -> "YYYY-MM-DDTHH:mm" (heure du Maroc), valeur d'un datetime-local. */
export const toLocalInput = (ms: number): string => `${dayKey(ms)}T${hhmm(ms)}`;

export function dueLabel(dueAt: number | null, now = Date.now()): string {
    if (dueAt == null) return "sans échéance";
    if (dueAt < now) return "en retard";
    if (dayKey(dueAt) === dayKey(now)) return `aujourd'hui ${hhmm(dueAt)}`;
    return fmtDateTime(dueAt);
}
