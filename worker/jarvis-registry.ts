// Registre FERMÉ des actions que Jarvis peut proposer puis exécuter après « OUI ». Rien d'autre n'est exécutable.
import type { D1Like } from "./gallery-d1";
import { activeEdition } from "./editions-d1";
import { knownJid } from "./wa-contacts";
import { addMember, enqueue, memberByPhone } from "./wa-store";
import { normalizePhone } from "./wa-core";
import { READ_DENY, WRITE_DENY, dispatchWorkflow, tools, type GhEnv } from "./superassistant-tools";
import { GUARD, PROTECTED_TABLES } from "./jarvis-db";
import { addSched, cancelSched, describeSched, parseSched } from "./jarvis-sched";
import { exportVault } from "./vault-export";
import { deleteFile, fileName } from "./jarvis-files";
import { MAIL_ADDR, MAIL_EXCLUDED, mailCall } from "./jarvis-mail";
import { cfDnsAdd, cfDnsDelete, cfDnsUpdate, cfEmailRoutingSet, cfPurge, cfRollback, emailRetry, emailSend, isResendId, isVersionId, DNS_TYPES, EMAIL, WORKER, ZONE, ZONE_RE, type DnsRec, type ExtEnv } from "./jarvis-ext";

type Valid = { ok: true; payload: Record<string, unknown>; summary: string } | { ok: false; error: string };
export type ActionDef = {
    minLevel: "member" | "admin";
    validate(payload: unknown, db: D1Like): Valid | Promise<Valid>;
    run(env: GhEnv & ExtEnv & { DB: D1Like }, payload: Record<string, unknown>): Promise<string>;
};

const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const obj = (p: unknown): Record<string, unknown> | null => (p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : null);
type DayRow = { id: number; day_number: number; edition: number | null; date: string | null; capacity: number | null; registered_count: number | null };
/** Édition courante : active, sinon la plus haute de t_ramadan_days ; null si la colonne n'existe pas. */
async function currentEdition(db: D1Like): Promise<number | null> {
    const act = await activeEdition(db);
    if (act !== null) return act;
    try { return (await db.prepare("SELECT MAX(edition) AS e FROM t_ramadan_days").first<{ e: number | null }>())?.e ?? null; }
    catch { return null; }
}
/** Résout (day_number, édition) vers la ligne réelle ; édition absente => courante. */
async function resolveDay(db: D1Like, dayNo: number, edition?: number | null): Promise<DayRow | null> {
    const ed = edition ?? (await currentEdition(db));
    const sel = (cols: string) => `SELECT id, day_number, ${cols} FROM t_ramadan_days WHERE day_number=?`;
    try {
        if (ed !== null) return await db.prepare(sel("edition, date, capacity, registered_count") + " AND edition=?").bind(dayNo, ed).first<DayRow>();
        return await db.prepare(sel("NULL AS edition, date, capacity, registered_count")).bind(dayNo).first<DayRow>();
    } catch { // table sans registered_count
        const r = ed !== null
            ? await db.prepare(sel("edition, date, capacity, NULL AS registered_count") + " AND edition=?").bind(dayNo, ed).first<DayRow>()
            : await db.prepare(sel("NULL AS edition, date, capacity, NULL AS registered_count")).bind(dayNo).first<DayRow>();
        return r;
    }
}
const posInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;
const where = (d: DayRow) => `jour ${d.day_number} (édition ${d.edition ?? "?"}${d.date ? ", " + d.date : ""})`;

// Même règles que superassistant-tools (safe + WRITE_DENY + READ_DENY), plus : pas de chemin absolu ni de segment « . ».
export function pathOk(p: unknown): p is string {
    if (typeof p !== "string" || !p || p.length > 300) return false;
    if (p.startsWith("/") || p.includes("..") || /[\0\\]/.test(p)) return false;
    if (p.split("/").some(s => s === "." || s === "")) return false;
    return !WRITE_DENY.test(p) && !READ_DENY.test(p) && !/^\.github\//i.test(p);
}

const dayDef = (check: (o: Record<string, unknown>) => string | null, col: "is_open" | "capacity", keep: string, arg: (o: any) => unknown, say: (d: DayRow, o: any) => string, done: (o: any) => string): ActionDef => ({
    minLevel: "member",
    async validate(payload, db) {
        const o = obj(payload);
        if (!o || !posInt(o.day_number)) return bad("day_number invalide (entier ≥ 1)");
        if (o.edition !== undefined && !posInt(o.edition)) return bad("edition invalide (entier ≥ 1)");
        const e = check(o);
        if (e) return bad(e);
        const d = await resolveDay(db, o.day_number, o.edition as number | undefined);
        if (!d) return bad("jour inexistant");
        const clean: Record<string, unknown> = { day_number: d.day_number, [keep]: o[keep] };
        if (d.edition !== null) clean.edition = d.edition;
        return { ok: true, payload: clean, summary: say(d, o) };
    },
    async run(env, o) {
        if (!posInt(o.day_number)) throw new Error("jour inexistant");
        const d = await resolveDay(env.DB, o.day_number, o.edition as number | undefined);
        if (!d) throw new Error("jour inexistant");
        const r = await env.DB.prepare(`UPDATE t_ramadan_days SET ${col}=?, updated_at=? WHERE id=?`).bind(arg(o), new Date(Date.now()).toISOString(), d.id).run();
        if (r.meta?.changes === 0) throw new Error("jour inexistant");
        return done(o);
    },
});

/** Ajoutée côté serveur à l'envoi (jamais dans le texte validé), sans le tag #mrjar : il ferait écho dans le conteneur. */
export const WA_SIGNATURE = "\n— Mr. Jar, l'assistant personnel de Reda";
const TRIGGER = /#mrjar|hey\s+jarvis/i;
const label = (s: string) => s.replace(/[\u0000-\u001f*_~`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

export const ACTIONS: Record<string, ActionDef> = {
    day_set_open: dayDef(
        o => (typeof o.open === "boolean" ? null : "open doit être booléen"),
        "is_open", "open", o => (o.open ? 1 : 0),
        (d, o) => `${o.open ? "Ouvrir" : "Fermer"} le ${where(d)} aux inscriptions`,
        o => (o.open ? "jour ouvert" : "jour fermé"),
    ),
    day_set_capacity: dayDef(
        o => (Number.isInteger(o.capacity) && (o.capacity as number) >= 0 && (o.capacity as number) <= 2000 ? null : "capacité : entier entre 0 et 2000"),
        "capacity", "capacity", o => o.capacity,
        (d, o) => `Fixer la capacité du ${where(d)} à ${o.capacity}` + (d.registered_count != null && o.capacity < d.registered_count ? ` (attention : ${d.registered_count} déjà inscrits)` : ""),
        o => `capacité fixée à ${o.capacity}`,
    ),
    site_pr: {
        minLevel: "admin",
        validate(payload) {
            const o = obj(payload);
            if (!o || typeof o.title !== "string" || !o.title.trim() || o.title.length > 120) return bad("titre : 1 à 120 caractères");
            if (/[\r\n\t\u0000-\u001f]/.test(o.title)) return bad("titre : caractères de contrôle interdits");
            const files = o.files;
            if (!Array.isArray(files) || files.length < 1 || files.length > 5) return bad("1 à 5 fichiers");
            const seen = new Set<string>();
            for (const f of files) {
                const x = obj(f);
                if (!x || !pathOk(x.path)) return bad("chemin interdit ou invalide : " + String(obj(f)?.path));
                if (typeof x.content !== "string" || x.content.length > 100_000) return bad("contenu absent ou > 100 000 caractères");
                if (seen.has(x.path as string)) return bad("chemin en double");
                seen.add(x.path as string);
            }
            const clean = files.map(f => ({ path: (f as any).path, content: (f as any).content }));
            return { ok: true, payload: { title: o.title, files: clean }, summary: `Ouvrir une PR « ${o.title.replace(/[*_~`]/g, " ")} » (${files.length} fichier${files.length > 1 ? "s" : ""} : ${clean.map(f => String(f.path).replace(/[*_~`]/g, " ").slice(0, 80)).join(", ")})` };
        },
        async run(env, payload) {
            // Re-valide tout avant la moindre requête GitHub.
            const v = await ACTIONS.site_pr.validate(payload, env.DB);
            if (!v.ok) throw new Error(v.error);
            const { title, files } = v.payload as { title: string; files: { path: string; content: string }[] };
            const t = tools(env, false), call = (n: string, a: Record<string, unknown>) => t.find(x => x.name === n)!.run(a);
            const branch = `ai/jarvis-${Date.now()}`;
            await call("create_branch", { name: branch });
            for (const f of files) await call("write_file", { path: f.path, content: f.content, message: `jarvis: ${title}`, branch });
            const out = String(await call("open_pr", { title, head: branch, body: `Proposée par Jarvis (WhatsApp), validée par OUI.` }));
            return out.match(/https:\/\/\S+/)?.[0] ?? out;
        },
    },
};

ACTIONS.wa_send = {
    minLevel: "admin",
    async validate(payload, db) {
        const o = obj(payload);
        if (!o || typeof o.to !== "string" || !o.to.trim() || o.to.length > 120) return bad("destinataire (jid) invalide");
        if (typeof o.text !== "string" || !o.text.trim() || o.text.length > 1000) return bad("texte : 1 à 1000 caractères");
        if (TRIGGER.test(o.text)) return bad("texte : le tag #mrjar / « hey jarvis » est interdit");
        const k = await knownJid(db, o.to);
        if (!k) return bad("destinataire inconnu : résous-le d'abord avec wa_contacts_search");
        const who = label(k.name) || k.jid;
        return { ok: true, payload: { to: k.jid, text: o.text }, summary: `Envoyer à ${who} (${k.jid}) : « ${o.text} »` };
    },
    async run(env, payload) {
        const v = await ACTIONS.wa_send.validate(payload, env.DB);
        if (!v.ok) throw new Error(v.error);
        const { to, text } = v.payload as { to: string; text: string };
        await enqueue(env.DB, to, text + WA_SIGNATURE, Date.now());
        const k = await knownJid(env.DB, to);
        return `Message mis en file pour ${label(k?.name ?? "") || to}`;
    },
};

// Cloudflare et Resend (propriétaire seule, après « oui »).
const noCtl = (v: string) => !/[\u0000-\u001f]/.test(v);
ACTIONS.cf_purge_cache = {
    minLevel: "admin",
    validate: () => ({ ok: true, payload: {}, summary: `Vider tout le cache Cloudflare de ${ZONE} (le site se rechargera plus lentement un moment)` }),
    run: env => cfPurge(env),
};
ACTIONS.cf_rollback = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !isVersionId(o.version_id)) return bad("version_id : identifiant de version du Worker (voir cf_status)");
        return { ok: true, payload: { version_id: o.version_id }, summary: `Remettre le Worker ${WORKER} (backoffice et API) à la version ${o.version_id}` };
    },
    run: (env, p) => cfRollback(env, String(p.version_id)),
};
ACTIONS.site_deploy = {
    minLevel: "admin",
    validate: () => ({ ok: true, payload: {}, summary: "Déployer le site en production (workflow GitHub de déploiement, branche principale)" }),
    async run(env) { return String(await tools(env, true).find(x => x.name === "deploy")!.run({})); },
};
ACTIONS.email_send = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || typeof o.to !== "string" || !EMAIL.test(o.to.trim()) || o.to.length > 200) return bad("destinataire : une seule adresse e-mail valide");
        if (typeof o.subject !== "string" || !o.subject.trim() || o.subject.length > 150 || !noCtl(o.subject)) return bad("objet : 1 à 150 caractères, sans retour à la ligne");
        if (typeof o.text !== "string" || !o.text.trim() || o.text.length > 5000) return bad("texte : 1 à 5000 caractères");
        if (TRIGGER.test(o.text) || TRIGGER.test(o.subject)) return bad("le tag #mrjar / « hey jarvis » est interdit");
        const to = o.to.trim().toLowerCase();
        return { ok: true, payload: { to, subject: o.subject.trim(), text: o.text }, summary: `Envoyer un e-mail à ${to}, objet « ${o.subject.trim()} » : « ${o.text} »` };
    },
    run(env, p) { return emailSend(env, p as { to: string; subject: string; text: string }); },
};
ACTIONS.email_retry = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !isResendId(o.email_id)) return bad("email_id : identifiant Resend (voir email_log)");
        return { ok: true, payload: { email_id: o.email_id }, summary: `Renvoyer l'e-mail Resend ${o.email_id} (même destinataire, même contenu)` };
    },
    run: (env, p) => emailRetry(env, String(p.email_id)),
};

// ── GitHub multi-dépôts, DNS Cloudflare, workflows et terminal isolé (admin, après « oui ») ──
const REPO_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const ghRepo = (v: unknown): v is string => typeof v === "string" && REPO_RE.test(v);
const cfId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
const safeTxt = (v: string) => v.replace(/[*_~`]/g, " ").slice(0, 120);

ACTIONS.gh_pr = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !ghRepo(o.repo)) return bad("repo : propriétaire/dépôt (ex. MySpaceBoats/ThreeFields)");
        if (typeof o.title !== "string" || !o.title.trim() || o.title.length > 150 || !noCtl(o.title)) return bad("titre : 1 à 150 caractères, sans retour à la ligne");
        const files = o.files;
        if (!Array.isArray(files) || files.length < 1 || files.length > 10) return bad("files : 1 à 10 fichiers");
        const seen = new Set<string>();
        for (const f of files) {
            const x = obj(f);
            if (!x || !pathOk(x.path)) return bad("chemin de fichier refusé");
            if (typeof x.content !== "string" || x.content.length > 100_000) return bad("contenu absent ou > 100 000 caractères");
            if (seen.has(x.path as string)) return bad("chemin en double");
            seen.add(x.path as string);
        }
        const clean = files.map(f => ({ path: (f as any).path, content: (f as any).content }));
        return { ok: true, payload: { repo: o.repo, title: o.title, files: clean }, summary: `Ouvrir une PR « ${safeTxt(o.title)} » sur ${o.repo} (${clean.length} fichier${clean.length > 1 ? "s" : ""} : ${clean.map(f => safeTxt(String(f.path)).slice(0, 80)).join(", ")})` };
    },
    async run(env, payload) {
        const v = await ACTIONS.gh_pr.validate(payload, env.DB);
        if (!v.ok) throw new Error(v.error);
        const { repo, title, files } = v.payload as { repo: string; title: string; files: { path: string; content: string }[] };
        const t = tools(env, false), call = (n: string, a: Record<string, unknown>) => t.find(x => x.name === n)!.run({ ...a, repo });
        const branch = `ai/jarvis-${Date.now()}`;
        await call("create_branch", { name: branch });
        for (const f of files) await call("write_file", { path: f.path, content: f.content, message: `jarvis: ${title}`, branch });
        const out = String(await call("open_pr", { title, head: branch, body: "Proposée par Jarvis (WhatsApp), validée par OUI." }));
        return out.match(/https:\/\/\S+/)?.[0] ?? out;
    },
};
ACTIONS.gh_merge = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !ghRepo(o.repo)) return bad("repo : propriétaire/dépôt");
        if (!posInt(o.number)) return bad("number : numéro de PR (entier ≥ 1, voir gh_list_prs)");
        const method = o.method === undefined ? "squash" : o.method;
        if (method !== "merge" && method !== "squash" && method !== "rebase") return bad("method : merge, squash ou rebase");
        return { ok: true, payload: { repo: o.repo, number: o.number, method }, summary: `Fusionner la PR #${o.number} de ${o.repo} (${method})` };
    },
    run: async (env, p) => String(await tools(env, true).find(x => x.name === "merge_pr")!.run({ repo: p.repo, number: p.number, method: p.method })),
};
ACTIONS.gh_workflow = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !ghRepo(o.repo)) return bad("repo : propriétaire/dépôt");
        if (typeof o.workflow !== "string" || !/^[\w.-]{1,80}\.ya?ml$/.test(o.workflow)) return bad("workflow : nom de fichier .yml (ex. deploy.yml)");
        if (o.ref !== undefined && (typeof o.ref !== "string" || !/^[\w./-]{1,100}$/.test(o.ref) || o.ref.includes(".."))) return bad("ref : nom de branche invalide");
        return { ok: true, payload: { repo: o.repo, workflow: o.workflow, ...(o.ref ? { ref: o.ref } : {}) }, summary: `Lancer le workflow ${o.workflow} de ${o.repo}${o.ref ? " sur " + o.ref : " (branche par défaut)"} (déploiement ou CI)` };
    },
    run: (env, p) => dispatchWorkflow(env, String(p.repo), String(p.workflow), p.ref as string | undefined),
};

const dnsRec = (o: Record<string, unknown>): { ok: true; rec: DnsRec } | { ok: false; error: string } => {
    if (typeof o.zone !== "string" || !ZONE_RE.test(o.zone)) return bad("zone : nom de domaine (voir cf_zones)");
    if (typeof o.type !== "string" || !(DNS_TYPES as readonly string[]).includes(o.type.toUpperCase())) return bad("type : " + DNS_TYPES.join(", "));
    if (typeof o.name !== "string" || !o.name.trim() || o.name.length > 253 || !noCtl(o.name)) return bad("name : nom complet de l'enregistrement");
    if (typeof o.content !== "string" || !o.content.trim() || o.content.length > 2000 || !noCtl(o.content)) return bad("content : valeur de l'enregistrement");
    if (o.priority !== undefined && !(Number.isInteger(o.priority) && (o.priority as number) >= 0 && (o.priority as number) <= 65535)) return bad("priority : entier 0-65535");
    if (o.ttl !== undefined && !(o.ttl === 1 || (Number.isInteger(o.ttl) && (o.ttl as number) >= 60 && (o.ttl as number) <= 86400))) return bad("ttl : 1 (auto) ou 60-86400");
    return { ok: true, rec: { zone: o.zone.toLowerCase(), type: o.type.toUpperCase(), name: o.name.trim(), content: o.content.trim(), priority: o.priority as number | undefined, ttl: o.ttl as number | undefined, proxied: o.proxied === true } };
};
const dnsSay = (r: DnsRec) => `${r.type} ${safeTxt(r.name)}${r.priority !== undefined ? " (prio " + r.priority + ")" : ""} → ${safeTxt(r.content)} sur ${r.zone}`;
ACTIONS.cf_dns_add = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload), r = o ? dnsRec(o) : bad("payload invalide");
        return r.ok ? { ok: true, payload: { ...r.rec }, summary: "Ajouter l'enregistrement DNS " + dnsSay(r.rec) } : r;
    },
    run: (env, p) => cfDnsAdd(env, p as unknown as DnsRec),
};
ACTIONS.cf_dns_update = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !cfId(o.id)) return bad("id : identifiant d'enregistrement (32 caractères, voir cf_dns_list)");
        const r = dnsRec(o);
        return r.ok ? { ok: true, payload: { id: o.id, ...r.rec }, summary: `Remplacer l'enregistrement DNS ${o.id} par ${dnsSay(r.rec)}` } : r;
    },
    run: (env, p) => cfDnsUpdate(env, String(p.id), p as unknown as DnsRec),
};
ACTIONS.cf_dns_delete = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || typeof o.zone !== "string" || !ZONE_RE.test(o.zone)) return bad("zone : nom de domaine (voir cf_zones)");
        if (!cfId(o.id)) return bad("id : identifiant d'enregistrement (voir cf_dns_list)");
        return { ok: true, payload: { zone: o.zone.toLowerCase(), id: o.id }, summary: `Supprimer l'enregistrement DNS ${o.id} de ${o.zone.toLowerCase()} (les NS et SOA sont refusés)` };
    },
    run: (env, p) => cfDnsDelete(env, String(p.zone), String(p.id)),
};
ACTIONS.cf_email_routing = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || typeof o.zone !== "string" || !ZONE_RE.test(o.zone)) return bad("zone : nom de domaine");
        if (typeof o.enabled !== "boolean") return bad("enabled : true ou false");
        return { ok: true, payload: { zone: o.zone.toLowerCase(), enabled: o.enabled }, summary: `${o.enabled ? "Activer" : "Désactiver"} Cloudflare Email Routing sur ${o.zone.toLowerCase()} (${o.enabled ? "ses MX remplacent les MX existants" : "ses MX sont retirés"})` };
    },
    run: (env, p) => cfEmailRoutingSet(env, String(p.zone), p.enabled === true),
};
// Tâches planifiées / veille : « chat » et l'auteur sont posés par le serveur (propose_action), jamais par le modèle.
ACTIONS.sched_add = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        const p = parseSched(o);
        if (typeof p === "string") return bad(p);
        if (typeof o!.chat !== "string" || typeof o!.phone !== "string") return bad("conversation inconnue");
        return { ok: true, payload: { ...p, chat: o!.chat, phone: o!.phone, name: String(o!.name ?? "").slice(0, 80) }, summary: `Planifier ${describeSched(p)} (${p.watch ? "veille : message seulement s'il y a quelque chose à signaler" : "tâche : réponse à chaque fois"}) : « ${p.prompt.replace(/\s+/g, " ").slice(0, 300)} »` };
    },
    async run(env, p) { return `Tâche planifiée #${await addSched(env.DB, p as any, Date.now())}`; },
};
ACTIONS.sched_cancel = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !Number.isInteger(o.id) || (o.id as number) < 1) return bad("id : numéro de la tâche (voir schedule_list)");
        return { ok: true, payload: { id: o.id }, summary: `Annuler la tâche planifiée #${o.id}` };
    },
    async run(env, p) { return (await cancelSched(env.DB, Number(p.id))) ? `Tâche #${p.id} annulée` : `Tâche #${p.id} introuvable`; },
};
// Écriture ciblée en base de production : UN UPDATE ou DELETE avec WHERE, 50 lignes max, nombre de lignes annoncé puis revérifié avant d'exécuter.
const DB_EXEC_MAX = 50;
const DB_EXEC = /^(?:delete\s+from\s+(\w+)\s+where\s+([\s\S]+)|update\s+(\w+)\s+set\s+[\s\S]+?\swhere\s+([\s\S]+))$/i;
const DB_EXEC_DENY = /payment|paiement|\baudit|^wa_|\bwa_|\bsqlite_|\bpragma|\b(?:attach|drop|alter|create|vacuum|replace|insert)\b|--|\/\*/i;
async function dbExecParse(db: D1Like, sql: unknown): Promise<{ sql: string; table: string; where: string; n: number } | string> {
    if (typeof sql !== "string") return "sql : une requête UPDATE ou DELETE";
    const q = sql.trim().replace(/;+\s*$/, "");
    if (!q || q.length > 1500 || q.includes(";") || /\0/.test(q)) return "sql : une seule instruction, 1500 caractères max";
    if (GUARD.test(q) || DB_EXEC_DENY.test(q)) return "requête refusée : table, colonne ou mot-clé protégé";
    const m = DB_EXEC.exec(q);
    if (!m) return "sql : « DELETE FROM table WHERE … » ou « UPDATE table SET … WHERE … » seulement (WHERE obligatoire)";
    const table = (m[1] ?? m[3]).toLowerCase(), where = m[2] ?? m[4];
    if (PROTECTED_TABLES.includes(table) || !(await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?").bind(table).first())) return "table inconnue ou protégée";
    const n = (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())?.n ?? 0;
    if (n === 0) return "aucune ligne ne correspond : rien à faire";
    if (n > DB_EXEC_MAX) return `${n} lignes concernées : maximum ${DB_EXEC_MAX} par action, resserre le WHERE`;
    return { sql: q, table, where, n };
}
ACTIONS.db_exec = {
    minLevel: "admin",
    async validate(payload, db) {
        const o = obj(payload);
        const r = await dbExecParse(db, o?.sql);
        if (typeof r === "string") return bad(r);
        return { ok: true, payload: { sql: r.sql, n: r.n }, summary: `Exécuter en base de production (${r.n} ligne${r.n > 1 ? "s" : ""} touchée${r.n > 1 ? "s" : ""}) : ${r.sql.replace(/\s+/g, " ").slice(0, 400)}` };
    },
    async run(env, p) {
        const r = await dbExecParse(env.DB, p.sql);
        if (typeof r === "string") throw new Error(r);
        if (r.n !== p.n) throw new Error(`les données ont changé (${r.n} ligne(s) au lieu de ${String(p.n)}) : redemande`);
        await env.DB.prepare(r.sql).run();
        return `${r.n} ligne${r.n > 1 ? "s" : ""} modifiée${r.n > 1 ? "s" : ""} dans ${r.table}`;
    },
};
// Terminal Linux du conteneur Cloudflare Sandbox : SANS identifiants (allow=false), jamais d'accès à tes secrets ni à ton Mac.
ACTIONS.sh_run = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || typeof o.command !== "string" || !o.command.trim() || o.command.length > 2000 || /\0/.test(o.command)) return bad("command : 1 à 2000 caractères");
        const t = o.timeout_s === undefined ? 120 : o.timeout_s;
        if (!Number.isInteger(t) || (t as number) < 5 || (t as number) > 600) return bad("timeout_s : 5 à 600");
        return { ok: true, payload: { command: o.command, timeout_s: t }, summary: `Exécuter dans le conteneur isolé (sans identifiants) : ${o.command.replace(/[\r\n]+/g, " ; ").slice(0, 300)}` };
    },
    async run(env, p) {
        const sb = (env as { Sandbox?: unknown }).Sandbox;
        if (!sb) throw new Error("conteneur indisponible (binding Sandbox absent)");
        const shell = (await import("@cloudflare/sandbox")).getSandbox(sb as any, "jarvis", { sleepAfter: "10m" });
        return String(await tools(env, false, shell as any).find(x => x.name === "sh")!.run({ command: p.command, timeout_s: p.timeout_s }));
    },
};

// Boîtes mail MakerHost (hors brighterminds.fr) : envoi et classement après « oui » ; jamais de suppression.
const mailBox = (v: unknown): v is string => typeof v === "string" && v.length <= 200 && MAIL_ADDR.test(v.trim()) && !MAIL_EXCLUDED.test(v.trim());
const mailFolder = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 80 && noCtl(v);
ACTIONS.mail_send = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !mailBox(o.box)) return bad("box : adresse d'une de tes boîtes (voir mail_boxes ; brighterminds.fr exclu)");
        if (typeof o.to !== "string" || !MAIL_ADDR.test(o.to.trim()) || o.to.length > 200) return bad("destinataire : une seule adresse e-mail valide");
        if (typeof o.subject !== "string" || !o.subject.trim() || o.subject.length > 150 || !noCtl(o.subject)) return bad("objet : 1 à 150 caractères, sans retour à la ligne");
        if (typeof o.text !== "string" || !o.text.trim() || o.text.length > 5000) return bad("texte : 1 à 5000 caractères");
        if (TRIGGER.test(o.text) || TRIGGER.test(o.subject)) return bad("le tag #mrjar / « hey jarvis » est interdit");
        const box = o.box.trim().toLowerCase(), to = o.to.trim().toLowerCase();
        return { ok: true, payload: { box, to, subject: o.subject.trim(), text: o.text }, summary: `Envoyer depuis ${box} un e-mail à ${to}, objet « ${safeTxt(o.subject.trim())} » : « ${o.text} »` };
    },
    run: async (env, p) => { const j = await mailCall(env, "send", p); return `E-mail envoyé depuis ${p.box} à ${j.to}`; },
};
ACTIONS.mail_move = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        if (!o || !mailBox(o.box)) return bad("box : adresse d'une de tes boîtes (voir mail_boxes)");
        if (!posInt(o.uid)) return bad("uid : entier ≥ 1 (voir mail_list)");
        if (!mailFolder(o.to)) return bad("to : dossier cible (voir mail_folders)");
        if (o.folder !== undefined && !mailFolder(o.folder)) return bad("folder : dossier source invalide");
        const box = o.box.trim().toLowerCase(), folder = (o.folder as string | undefined) ?? "INBOX";
        return { ok: true, payload: { box, uid: o.uid, folder, to: o.to }, summary: `Déplacer le message ${o.uid} de ${box} (${safeTxt(folder)}) vers « ${safeTxt(o.to)} » (rien n'est supprimé définitivement)` };
    },
    run: async (env, p) => { const j = await mailCall(env, "move", p); return `Message ${j.moved} déplacé vers « ${j.to} »`; },
};

ACTIONS.file_delete = {
    minLevel: "admin",
    async validate(payload, db) {
        const o = obj(payload);
        if (!o || !posInt(o.id)) return bad("id : numéro de fichier (voir files_list)");
        const n = await fileName(db, o.id);
        if (!n) return bad("fichier introuvable");
        return { ok: true, payload: { id: o.id }, summary: `Supprimer définitivement le fichier #${o.id} « ${safeTxt(n)} » de l'espace de stockage` };
    },
    run: (env, p) => deleteFile(env, env.DB, Number(p.id)),
};

ACTIONS.vault_export = {
    minLevel: "admin",
    validate: () => ({ ok: true, payload: {}, summary: "Exporter maintenant la mémoire de Jarvis (notes, tâches, événements, rappels, dépôts, fichiers, historique WhatsApp hors opt-out) vers le coffre Obsidian du dépôt GitHub privé jarvis-memory" }),
    run: async env => `Export du coffre : ${await exportVault(env, env.DB, Date.now())}`,
};

// Ajout d'un membre (niveau « member », lecture seule) : l'élévation en admin reste réservée à la page admin.
ACTIONS.wa_member_add = {
    minLevel: "admin",
    validate(payload) {
        const o = obj(payload);
        const phone = o && typeof o.phone === "string" ? normalizePhone(o.phone) : "";
        if (!phone) return bad("phone : numéro invalide (ex. +212 660139913)");
        if (typeof o.name !== "string" || !o.name.trim() || o.name.trim().length > 80 || !noCtl(o.name)) return bad("name : 1 à 80 caractères");
        const name = o.name.trim().replace(/^~+/, "").trim();
        return { ok: true, payload: { phone, name }, summary: `Ajouter ${safeTxt(name)} (+${phone}) comme membre du module WhatsApp Jarvis (lecture seule, niveau membre)` };
    },
    async run(env, p) {
        const phone = String(p.phone), cur = await memberByPhone(env.DB, phone);
        if (cur?.level === "admin") throw new Error(`${cur.name} est déjà administrateur : rien changé`);
        await addMember(env.DB, { phone, name: String(p.name), level: "member" });
        return `${p.name} (+${phone}) est maintenant membre${cur ? " (nom mis à jour)" : ""}`;
    },
};

export async function validateAction(kind: string, payload: unknown, level: "member" | "admin", db: D1Like): Promise<Valid> {
    const def = Object.prototype.hasOwnProperty.call(ACTIONS, kind) ? ACTIONS[kind] : undefined;
    if (!def) return bad("action inconnue : " + kind);
    if (def.minLevel === "admin" && level !== "admin") return bad("réservé aux admins");
    return def.validate(payload, db);
}
