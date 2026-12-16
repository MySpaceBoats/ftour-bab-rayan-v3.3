// Registre FERMÉ des actions que Jarvis peut proposer puis exécuter après « OUI ». Rien d'autre n'est exécutable.
import type { D1Like } from "./gallery-d1";
import { activeEdition } from "./editions-d1";
import { knownJid } from "./wa-contacts";
import { enqueue } from "./wa-store";
import { READ_DENY, WRITE_DENY, tools, type GhEnv } from "./superassistant-tools";

type Valid = { ok: true; payload: Record<string, unknown>; summary: string } | { ok: false; error: string };
export type ActionDef = {
    minLevel: "member" | "admin";
    validate(payload: unknown, db: D1Like): Valid | Promise<Valid>;
    run(env: GhEnv & { DB: D1Like }, payload: Record<string, unknown>): Promise<string>;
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
export const WA_SIGNATURE = "\n— envoyé par Jarvis, assistant de Reda";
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

export async function validateAction(kind: string, payload: unknown, level: "member" | "admin", db: D1Like): Promise<Valid> {
    const def = Object.prototype.hasOwnProperty.call(ACTIONS, kind) ? ACTIONS[kind] : undefined;
    if (!def) return bad("action inconnue : " + kind);
    if (def.minLevel === "admin" && level !== "admin") return bad("réservé aux admins");
    return def.validate(payload, db);
}
