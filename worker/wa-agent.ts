import type { D1Like } from "./gallery-d1";
import { hasTag, neutralizeTag, normalizePhone, openSession, parseConfirmation, phoneFromJid, sealSession, stripTag, typingMs } from "./wa-core";
import * as store from "./wa-store";
import { answerCommand, rateLimitReply, trackCommand, untrackCommand, type JarvisEnv } from "./jarvis";
import type { Actor } from "./jarvis-tools";
import type { GhEnv } from "./superassistant-tools";
import { chatStatus, disableChat, enableChat, disabledChats, parseHistoryCommand, recordHistory } from "./wa-history";
import { ACTIONS } from "./jarvis-registry";
import { report } from "./jarvis-report";
import { MAX_AUDIO_BYTES, MAX_AUDIO_SECONDS, SPOKEN, base64Bytes, spokenTrigger, transcribe } from "./wa-audio";
import { MAX_FILE, cleanName, saveFile } from "./jarvis-files";
import { takeResync, upsertContacts } from "./wa-contacts";
import { cancelAction, claimForExecution, finishAction, pendingFor } from "./jarvis-actions";

const dayMonth = (ms: number) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Africa/Casablanca", day: "2-digit", month: "2-digit" }).format(new Date(ms));

export type WaEnv = { DB?: D1Like; WA_AGENT_SECRET?: string; WA_SESSION_KEY?: string; WA_DAILY_MAX?: string; AI?: { run(model: string, input: unknown): Promise<unknown> }; JARVIS_FILES?: unknown } & JarvisEnv;
type Inbound = { id: string; group: string; from: string; text: string; context?: string[]; self?: boolean };
export type AnswerFn = (a: { actor: Actor; text: string; context: string[]; chat: string }) => Promise<string>;
type WaitUntil = (p: Promise<unknown>) => void;

type ExecEnv = GhEnv & { DB: D1Like };
export const ANSWER_DEADLINE_MS = 24_000;
const SLOW = "Je mets trop de temps à répondre (modèle lent). Réessaie dans un instant, avec une demande plus courte ou plus précise.";
const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200);

/** Confirmation déterministe (sans modèle) : claim, exécution, puis seulement ensuite le message « Fait ». */
async function confirm(db: D1Like, actor: Actor, c: { verdict: "yes" | "no"; id?: number }, now: number, env?: ExecEnv): Promise<{ text: string; executed: boolean }> {
    const who = { phone: actor.phone, level: actor.level };
    const say = (text: string) => ({ text, executed: false });
    if (actor.level !== "admin") return say("Lecture seule : cette action est réservée aux admins.");
    let id = c.id;
    if (id === undefined) {
        const pend = await pendingFor(db, actor.phone, now);
        if (pend.length > 1) {
            const list = pend.slice(0, 5).map(p => `#${p.id} : ${clip(p.summary).slice(0, 80)}`).join("\n");
            return say(`Plusieurs actions en attente : précisez l'id (ex. « #mrjar ${c.verdict === "yes" ? "oui" : "non"} ${pend[0].id} »).\n${list}`);
        }
        id = pend[0]?.id;
    }
    if (c.verdict === "no") return say(id !== undefined && (await cancelAction(db, id, who, now)) ? "Annulé." : "Rien à annuler.");
    if (id === undefined) return say("Aucune action en attente.");
    // Niveau revérifié avant le claim (l'auteur a pu être rétrogradé depuis la proposition) : l'action reste pending.
    const pre = await db.prepare("SELECT kind FROM jarvis_actions WHERE id=? AND status='pending'").bind(id).first<{ kind: string }>();
    if (pre && Object.prototype.hasOwnProperty.call(ACTIONS, pre.kind) && ACTIONS[pre.kind].minLevel === "admin" && actor.level !== "admin") return say("Réservé aux admins.");
    const r = await claimForExecution(db, id, who, now);
    if (!r.ok) return say(r.reason === "expired" ? "Cette action a expiré, redemande-la." : r.reason === "forbidden" ? "Seul l'auteur ou un admin peut confirmer." : "Aucune action en attente.");
    const done = id;
    const fail = async (msg: string) => {
        await report(env ?? {}, { kind: "action:" + (r.row?.kind ?? "?"), status: "failed", summary: clip(msg) }, now);
        try { await finishAction(db, done, false, clip(msg), now); } catch (e) { console.error("jarvis: finishAction(échec) a échoué", done, e); }
        return say("Échec : " + clip(msg));
    };
    const def = Object.prototype.hasOwnProperty.call(ACTIONS, r.row.kind) ? ACTIONS[r.row.kind] : undefined;
    if (!def) return fail("action inconnue");
    if (!env) return fail("exécution indisponible");
    try {
        const result = clip(await def.run(env, JSON.parse(r.row.payload)));
        await report(env, { kind: "action:" + r.row.kind, summary: clip(r.row.summary) }, now);
        // Exécution réelle faite : une erreur de journalisation ne doit jamais devenir un faux échec.
        try { await finishAction(db, done, true, result, now); }
        catch (e) { console.error("jarvis: finishAction a échoué après exécution", done, e); return { text: `Fait : ${result} (journal non enregistré)`, executed: true }; }
        return { text: "Fait : " + result, executed: true };
    } catch (e) {
        return fail(e instanceof Error ? e.message : "erreur");
    }
}

const FAILURE = "Je n'ai pas pu traiter cette demande.";

function boundContext(v: unknown): string[] {
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string").slice(-30).map(x => x.slice(0, 1500));
}

export { neutralizeTag };
const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
const ECHO_GAP = 15 * 60_000;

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

export async function handleInbound(db: D1Like, m: Inbound, now: number, answer?: AnswerFn, waitUntil?: WaitUntil, env?: ExecEnv): Promise<"ignored" | "duplicate" | "refused" | "replied"> {
    const group = await store.getGroup(db);
    if (!hasTag(m.text)) return "ignored";
    const configured = (!!group && group.jid === m.group) || (m.group.endsWith("@g.us") && await store.isActiveGroup(db, m.group));
    // Écho d'un envoi de Jarvis (même groupe, 15 dernières minutes) : jamais une commande, même tagué.
    const recentOut = await db.prepare("SELECT text FROM wa_outbox WHERE group_jid=? AND created_at > ? ORDER BY id DESC LIMIT 100")
        .bind(m.group, now - ECHO_GAP).all<{ text: string }>();
    const nt = norm(m.text);
    const nu = norm(stripTag(m.text)); // self-chat : le conteneur préfixe « #mrjar », les envois de Jarvis sont stockés sans tag
    if (recentOut.results.some(r => { const o = norm(r.text); return o === nt || o === nu; })) return "ignored";
    const phone = phoneFromJid(m.from);
    const member = phone ? await store.memberByPhone(db, phone) : null;
    // Hors groupe configuré (autres groupes, conversations individuelles) : un non-membre n'obtient aucune trace ni réponse (silence total).
    if ((!phone || !member) && !configured) return "ignored";
    const id = await store.recordInbox(db, { waId: m.id, groupJid: m.group, phone, text: m.text }, now);
    if (id === null) return "duplicate";
    if (!phone || !member) {
        const recent = await db.prepare("SELECT 1 AS x FROM wa_outbox WHERE group_jid=? AND text=? AND created_at > ? LIMIT 1")
            .bind(m.group, REFUSAL, now - REFUSAL_GAP).first();
        if (!recent) await store.enqueue(db, m.group, REFUSAL, now);
        return "refused";
    }
    // Propriétaire seul : l'écriture exige admin ET numéro == celui de la ligne (échec fermé si inconnu). Un seul endroit ; tout l'aval lit actor.level.
    const linePhone = await store.getLinePhone(db);
    const isOwner = linePhone !== "" && normalizePhone(member.phone) === linePhone;
    const actor: Actor = { phone: member.phone, name: member.name, level: isOwner && member.level === "admin" ? "admin" : "member", ...(m.self === true ? { self: true } : {}) };
    const conf = parseConfirmation(stripTag(m.text));
    const hc = parseHistoryCommand(stripTag(m.text));
    const run = (async () => {
        try {
            if (conf) {
                const lim = await rateLimitReply(db, actor.phone, now);
                if (lim !== null) { if (lim) await store.enqueue(db, m.group, lim, now); return; }
                const c = await confirm(db, actor, conf, now, env);
                // Non-propriétaire : une même réponse par chat et par minute (sinon spam du plafond quotidien partagé).
                if (actor.level !== "admin" && await db.prepare("SELECT 1 AS x FROM wa_outbox WHERE group_jid=? AND text=? AND created_at > ? LIMIT 1").bind(m.group, c.text, now - 60_000).first()) return;
                try { await store.enqueue(db, m.group, c.text, now); }
                catch (e) { if (!c.executed) throw e; console.error("jarvis: enqueue du résultat a échoué après exécution", e); }
                return;
            }
            if (hc) {
                const lim = await rateLimitReply(db, actor.phone, now);
                if (lim !== null) { if (lim) await store.enqueue(db, m.group, lim, now); return; }
                let text: string;
                if (actor.level !== "admin") text = "Lecture seule : l'historique est réservé au propriétaire.";
                else if (hc === "on") { await enableChat(db, m.group, actor.phone, now); text = "Historique réactivé."; }
                else if (hc === "off") { await disableChat(db, m.group, now); text = "Historique désactivé et effacé pour cette conversation."; }
                else {
                    const st = await chatStatus(db, m.group);
                    text = st.enabled ? `Historique : enregistré (${st.count} message${st.count > 1 ? "s" : ""}${st.since ? `, depuis le ${dayMonth(st.since)}` : ""}).` : "Historique : désactivé pour cette conversation.";
                }
                if (actor.level !== "admin" && await db.prepare("SELECT 1 AS x FROM wa_outbox WHERE group_jid=? AND text=? AND created_at > ? LIMIT 1").bind(m.group, text, now - 60_000).first()) return;
                await store.enqueue(db, m.group, text, now);
                return;
            }
            // Cloudflare coupe une tâche de fond ~30 s après la réponse HTTP : sans garde-fou, un modèle lent => aucune réponse, même pas d'échec.
            const t0 = Date.now();
            await trackCommand(db, m.id, m.group, stripTag(m.text), now);
            const reply = await Promise.race([
                (answer ?? (a => answerCommand({}, db, a, now)))({ actor, text: m.text, context: boundContext(m.context), chat: m.group }),
                new Promise<string>(r => setTimeout(() => r(SLOW), ANSWER_DEADLINE_MS)),
            ]);
            console.log(`jarvis: réponse en ${Date.now() - t0} ms${reply === SLOW ? " (délai dépassé)" : ""}`);
            if (reply) await store.enqueue(db, m.group, neutralizeTag(reply), now);
            await untrackCommand(db, m.id);
        } catch (e) {
            console.error("jarvis: échec du traitement", e instanceof Error ? `${e.name}: ${e.message}\n${e.stack?.split("\n").slice(1, 4).join("\n")}` : e);
            await untrackCommand(db, m.id);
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
            return json({ result: await handleInbound(db, { id: body.id, group: body.group, from: body.from, text: body.text, context: boundContext(body.context), self: body.self === true }, now, answer, waitUntil, { ...env, DB: db }) });
        }
        if (route === "/history-chats" && request.method === "GET") return json({ disabled: await disabledChats(db) });
        if (route === "/history" && request.method === "POST") {
            if (![body.id, body.chat, body.text].every(str)) return json({ error: "Champs invalides" }, 400);
            if (hasTag(body.text) && parseHistoryCommand(stripTag(body.text)) !== null) return json({ result: "ignored" });
            const phone = phoneFromJid(str(body.from) ? body.from : "");
            const member = phone ? await store.memberByPhone(db, phone) : null;
            // Non-membre : préfixe "~" pour qu'un tiers ne puisse pas se faire passer pour un membre.
            const name = member?.name ?? "~" + ((str(body.name) && body.name.trim() ? body.name.trim().slice(0, 80) : phone) || "inconnu");
            const ts = Number.isFinite(body.ts) ? body.ts : now;
            return json({ result: (await recordHistory(db, { id: body.id, chat: body.chat, phone, name, text: body.text, ts }, now)) ? "stored" : "ignored" });
        }
        if (route === "/audio" && request.method === "POST") {
            if (![body.id, body.chat, body.audio].every(str)) return json({ error: "Champs invalides" }, 400);
            const ignored = () => json({ result: "ignored", triggered: false });
            if (!env.AI || (Number.isFinite(body.seconds) && body.seconds > MAX_AUDIO_SECONDS) || base64Bytes(body.audio) > MAX_AUDIO_BYTES) return ignored();
            const t = await transcribe(env.AI, body.audio);
            if (!t) return ignored();
            const linePhone = await store.getLinePhone(db);
            const from = str(body.from) && body.from ? body.from : body.fromMe === true && linePhone ? linePhone + "@s.whatsapp.net" : "";
            const phone = phoneFromJid(from);
            const member = phone ? await store.memberByPhone(db, phone) : null;
            const name = member?.name ?? "~" + ((str(body.name) && body.name.trim() ? body.name.trim().slice(0, 80) : phone) || "inconnu");
            const ts = Number.isFinite(body.ts) ? body.ts : now;
            // Une commande d'historique parlée n'est jamais stockée (comme /history) mais reste exécutée.
            const cmd = t.replace(new RegExp("^\\s*(?:" + SPOKEN.source + ")[\\s,:]*", "i"), "");
            const isCmd = parseHistoryCommand(cmd) !== null;
            const stored = !isCmd && await recordHistory(db, { id: body.id, chat: body.chat, phone, name, text: "🎤 " + t, ts }, now);
            // Non-membre : jamais transmis à handleInbound (il y enfilerait un refus).
            // Admin en message privé : tout vocal est traité, sans mot déclencheur (groupes : mot déclencheur requis).
            // Vocal transféré = paroles d'un tiers : enregistré, jamais exécuté.
            const triggered = !!member && body.forwarded !== true && (spokenTrigger(t) || (member.level === "admin" && !body.chat.endsWith("@g.us")));
            if (triggered) {
                const answer: AnswerFn = answerOverride ?? (a => answerCommand(env, db, a, now));
                await handleInbound(db, { id: body.id, group: body.chat, from, text: "#mrjar " + (isCmd ? cmd : t), context: [] }, now, answer, waitUntil, { ...env, DB: db });
            }
            return json({ result: stored ? "stored" : "ignored", triggered });
        }
        if (route === "/file" && request.method === "POST") {
            // Fichier reçu sur WhatsApp : rangé dans l'espace de stockage si l'expéditeur est membre (messages privés) ou si la légende réveille Jarvis (groupes).
            if (![body.id, body.chat, body.data].every(str)) return json({ error: "Champs invalides" }, 400);
            const ignored = () => json({ result: "ignored", stored: false });
            if (!env.JARVIS_FILES || base64Bytes(body.data) > MAX_FILE) return ignored();
            const caption = str(body.caption) ? body.caption.slice(0, 500) : "";
            const linePhone = await store.getLinePhone(db);
            const from = str(body.from) && body.from ? body.from : body.fromMe === true && linePhone ? linePhone + "@s.whatsapp.net" : "";
            const phone = phoneFromJid(from);
            const member = phone ? await store.memberByPhone(db, phone) : null;
            if (!member || (body.chat.endsWith("@g.us") && !hasTag(caption) && !spokenTrigger(caption))) return ignored();
            let saved;
            try {
                saved = await saveFile({ JARVIS_FILES: env.JARVIS_FILES }, db, { name: cleanName(body.filename), bytes: Uint8Array.from(atob(body.data), c => c.charCodeAt(0)), mime: str(body.mime) ? body.mime : undefined, owner: member.phone, chat: body.chat, source: "whatsapp", note: caption || undefined }, now);
            } catch { return ignored(); }
            const answer: AnswerFn = answerOverride ?? (a => answerCommand(env, db, a, now));
            const instr = stripTag(caption).trim();
            await handleInbound(db, { id: body.id, group: body.chat, from, text: `#mrjar J'ai envoyé le fichier « ${saved.name} » (n°${saved.id}, ${Math.ceil(saved.size / 1000)} Ko), rangé dans ton espace de stockage.${instr ? " Ma consigne : " + instr : " Accuse réception en une phrase."}`, context: [] }, now, answer, waitUntil, { ...env, DB: db });
            return json({ result: "stored", stored: true, id: saved.id });
        }
        if (route === "/contacts" && request.method === "POST") {
            if (!Array.isArray(body.contacts)) return json({ error: "contacts requis" }, 400);
            return json({ stored: await upsertContacts(db, body.contacts, now) });
        }
        if (route === "/claim" && request.method === "POST") {
            const rows = await store.claimOutbox(db, now, 5, Number(env.WA_DAILY_MAX) || 0);
            return json({ messages: rows.map(r => ({ id: r.id, group: r.group_jid, text: r.text, typingMs: r.group_jid.endsWith("@g.us") ? typingMs(r.text) : 0 })), resync: await takeResync(db) });
        }
        if (route === "/sent" && request.method === "POST") {
            if (typeof body.id !== "number" || typeof body.ok !== "boolean") return json({ error: "Champs invalides" }, 400);
            await store.markSent(db, body.id, body.ok, now, str(body.error) ? body.error : undefined);
            if (body.forbidden) console.warn("jarvis: WhatsApp a refusé un envoi (403)");
            return json({ ok: true });
        }
    } catch {
        return json({ error: "erreur interne" }, 500);
    }
    return json({ error: "Introuvable" }, 404);
}
