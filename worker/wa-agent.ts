import type { D1Like } from "./gallery-d1";
import { hasTag, openSession, phoneFromJid, sealSession, typingMs } from "./wa-core";
import * as store from "./wa-store";
import { answerCommand, type JarvisEnv } from "./jarvis";
import type { Actor } from "./jarvis-tools";

export type WaEnv = { DB?: D1Like; WA_AGENT_SECRET?: string; WA_SESSION_KEY?: string; WA_DAILY_MAX?: string } & JarvisEnv;
type Inbound = { id: string; group: string; from: string; text: string; context?: string[] };
export type AnswerFn = (a: { actor: Actor; text: string; context: string[] }) => Promise<string>;
type WaitUntil = (p: Promise<unknown>) => void;

const FAILURE = "Je n'ai pas pu traiter cette demande.";

function boundContext(v: unknown): string[] {
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string").slice(-10).map(x => x.slice(0, 500));
}

const REFUSAL = "Désolé, ce numéro n'est pas autorisé à me donner des ordres.";
const REFUSAL_GAP = 10 * 60_000;

function normalizeGroups(list: unknown[]): { jid: string; name: string }[] {
    const out: { jid: string; name: string }[] = [];
    for (const g of list as any[]) {
        if (out.length >= 200) break;
        if (!g || typeof g !== "object") continue;
        const jid = typeof g.jid === "string" ? g.jid : typeof g.id === "string" ? g.id : "";
        if (!jid) continue;
        out.push({ jid, name: typeof g.name === "string" ? g.name.trim().slice(0, 80) : "" });
    }
    return out;
}

export async function handleInbound(db: D1Like, m: Inbound, now: number, answer?: AnswerFn, waitUntil?: WaitUntil): Promise<"ignored" | "duplicate" | "refused" | "replied"> {
    const group = await store.getGroup(db);
    if (!group || group.jid !== m.group || !hasTag(m.text)) return "ignored";
    const phone = phoneFromJid(m.from);
    const id = await store.recordInbox(db, { waId: m.id, groupJid: m.group, phone, text: m.text }, now);
    if (id === null) return "duplicate";
    const member = phone ? await store.memberByPhone(db, phone) : null;
    if (!phone || !member) {
        const recent = await db.prepare("SELECT 1 AS x FROM wa_outbox WHERE group_jid=? AND text=? AND created_at > ? LIMIT 1")
            .bind(m.group, REFUSAL, now - REFUSAL_GAP).first();
        if (!recent) await store.enqueue(db, m.group, REFUSAL, now);
        return "refused";
    }
    const actor: Actor = { phone: member.phone, name: member.name, level: member.level };
    const run = (async () => {
        try {
            const reply = await (answer ?? (a => answerCommand({}, db, a, now)))({ actor, text: m.text, context: boundContext(m.context) });
            if (reply) await store.enqueue(db, m.group, reply, now);
        } catch {
            try { await store.enqueue(db, m.group, FAILURE, now); } catch { /* never throw out of waitUntil */ }
        }
    })();
    if (waitUntil) waitUntil(run); else await run;
    return "replied";
}

function safeEqual(a: string, b: string): boolean {
    const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
    let diff = x.length ^ y.length;
    for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
    return diff === 0;
}

export async function handleWaAgentRequest(request: Request, env: WaEnv, cors: Record<string, string>, waitUntil?: WaitUntil, answerOverride?: AnswerFn): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/wa-agent/")) return null;
    const route = url.pathname.slice("/api/wa-agent".length);
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

    if (!env.WA_AGENT_SECRET) return json({ error: "Agent non configuré" }, 503);
    const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
    if (!safeEqual(token, env.WA_AGENT_SECRET)) return json({ error: "Non autorisé" }, 401);
    if (!env.DB) return json({ error: "D1 non configuré" }, 503);
    const db = env.DB;
    const now = Date.now();

    let body: any = {};
    if (request.method === "POST" || request.method === "PUT") {
        const raw = await request.text();
        if (raw) { try { body = JSON.parse(raw); } catch { return json({ error: "JSON invalide" }, 400); } }
        if (body === null || typeof body !== "object" || Array.isArray(body)) return json({ error: "JSON invalide" }, 400);
    }
    const str = (v: unknown) => typeof v === "string";

    try {
        if (route === "/state" && request.method === "POST") {
            if (!str(body.status)) return json({ error: "status requis" }, 400);
            await store.saveState(db, { status: body.status, qr: body.qr, phone: body.phone, groups: Array.isArray(body.groups) ? normalizeGroups(body.groups) : undefined });
            return json({ ok: true });
        }
        if (route === "/session") {
            if (!env.WA_SESSION_KEY) return json({ error: "Clé de session absente" }, 503);
            if (request.method === "GET") {
                const sealed = await store.getSession(db);
                return json({ session: sealed ? await openSession(env.WA_SESSION_KEY, sealed) : null });
            }
            if (request.method === "PUT") {
                if (!str(body.session)) return json({ error: "session requise" }, 400);
                await store.putSession(db, await sealSession(env.WA_SESSION_KEY, body.session));
                return json({ ok: true });
            }
        }
        if (route === "/inbox" && request.method === "POST") {
            if (![body.id, body.group, body.from, body.text].every(str)) return json({ error: "Champs invalides" }, 400);
            const answer: AnswerFn = answerOverride ?? (a => answerCommand(env, db, a, now));
            return json({ result: await handleInbound(db, { id: body.id, group: body.group, from: body.from, text: body.text, context: boundContext(body.context) }, now, answer, waitUntil) });
        }
        if (route === "/claim" && request.method === "POST") {
            const rows = await store.claimOutbox(db, now, 5, Number(env.WA_DAILY_MAX) || 60);
            return json({ messages: rows.map(r => ({ id: r.id, group: r.group_jid, text: r.text, typingMs: typingMs(r.text) })) });
        }
        if (route === "/sent" && request.method === "POST") {
            if (typeof body.id !== "number" || typeof body.ok !== "boolean") return json({ error: "Champs invalides" }, 400);
            await store.markSent(db, body.id, body.ok, now, str(body.error) ? body.error : undefined);
            if (body.forbidden) await store.pauseFor(db, 6, now);
            return json({ ok: true });
        }
    } catch {
        return json({ error: "erreur interne" }, 500);
    }
    return json({ error: "Introuvable" }, 404);
}
