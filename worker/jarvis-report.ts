// Publie les événements de ce Jarvis vers le tableau de bord #mrjar (mrjar.comeonboard.xyz). Jamais bloquant, jamais d'exception.
export type ReportEnv = { DASH_URL?: string; DASH_INGEST_TOKEN?: string; JARVIS_PROJECT?: string; JARVIS_INSTANCE?: string };
export type ReportEvent = { project?: string; kind: string; status?: "ok" | "failed"; usd?: number; summary?: string; platform?: string };

export async function report(env: ReportEnv, e: ReportEvent, now: number): Promise<void> {
    if (!env.DASH_URL || !env.DASH_INGEST_TOKEN) return;
    try {
        await fetch(env.DASH_URL.replace(/\/$/, "") + "/api/ingest", {
            method: "POST", headers: { Authorization: "Bearer " + env.DASH_INGEST_TOKEN, "Content-Type": "application/json" }, signal: AbortSignal.timeout(3000),
            body: JSON.stringify({ project: e.project || env.JARVIS_PROJECT || "Ftour Bab Rayan", instance: env.JARVIS_INSTANCE || "ftour-bab-rayan-v2", platform: e.platform || "whatsapp", ts: now, kind: e.kind, status: e.status ?? "ok", usd: e.usd ?? 0, summary: (e.summary ?? "").slice(0, 300) }),
        });
    } catch { /* tableau de bord indisponible : Jarvis continue */ }
}
