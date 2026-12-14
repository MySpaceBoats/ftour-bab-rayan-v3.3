const TZ = "Africa/Casablanca";

const partsFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
});

const displayFmt = new Intl.DateTimeFormat("fr-FR", {
    timeZone: TZ,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
});

function wallParts(ms: number): { y: number; mo: number; d: number; h: number; mi: number } {
    const p: Record<string, number> = {};
    for (const part of partsFmt.formatToParts(new Date(ms))) {
        if (part.type !== "literal") p[part.type] = Number(part.value);
    }
    return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute };
}

/** Offset (ms) of Casablanca wall clock vs UTC at the given instant. */
function offsetAt(ms: number): number {
    const w = wallParts(ms);
    return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ms / 60000) * 60000;
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** "YYYY-MM-DDTHH:mm" Casablanca wall time -> epoch ms; null if malformed or nonexistent date. */
export function casablancaToMs(local: string): number | null {
    const m = LOCAL_RE.exec(local);
    if (!m) return null;
    const [y, mo, d, h, mi] = m.slice(1).map(Number);
    const asUtc = Date.UTC(y, mo - 1, d, h, mi);
    const chk = new Date(asUtc);
    if (
        chk.getUTCFullYear() !== y ||
        chk.getUTCMonth() !== mo - 1 ||
        chk.getUTCDate() !== d ||
        chk.getUTCHours() !== h ||
        chk.getUTCMinutes() !== mi
    ) {
        return null;
    }
    // Two-pass offset correction; deterministic for gaps/overlaps around DST/Ramadan switches.
    const first = asUtc - offsetAt(asUtc);
    return asUtc - offsetAt(first);
}

export function formatCasablanca(ms: number): string {
    return displayFmt.format(new Date(ms));
}

/** Epoch ms -> "YYYY-MM-DDTHH:mm" Casablanca, for datetime-local inputs. */
export function msToLocalInput(ms: number): string {
    const w = wallParts(ms);
    const p = (n: number, l = 2) => String(n).padStart(l, "0");
    return `${p(w.y, 4)}-${p(w.mo)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`;
}
