// Registre FERMÉ des actions que Jarvis peut proposer puis exécuter après « OUI ». Rien d'autre n'est exécutable.
import type { D1Like } from "./gallery-d1";
import { READ_DENY, WRITE_DENY, tools, type GhEnv } from "./superassistant-tools";

type Valid = { ok: true; payload: Record<string, unknown>; summary: string } | { ok: false; error: string };
export type ActionDef = {
    minLevel: "member" | "admin";
    validate(payload: unknown, db: D1Like): Valid | Promise<Valid>;
    run(env: GhEnv & { DB: D1Like }, payload: Record<string, unknown>): Promise<string>;
};

const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const obj = (p: unknown): Record<string, unknown> | null => (p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : null);
const dayNumber = async (db: D1Like, id: number) =>
    (await db.prepare("SELECT day_number FROM t_ramadan_days WHERE id=?").bind(id).first<{ day_number: number }>())?.day_number;

// Même règles que superassistant-tools (safe + WRITE_DENY + READ_DENY), plus : pas de chemin absolu ni de segment « . ».
function pathOk(p: unknown): p is string {
    if (typeof p !== "string" || !p || p.length > 300) return false;
    if (p.startsWith("/") || p.includes("..") || /[\0\\]/.test(p)) return false;
    if (p.split("/").some(s => s === "." || s === "")) return false;
    return !WRITE_DENY.test(p) && !READ_DENY.test(p) && !/^\.github\//i.test(p);
}

const dayDef = (check: (o: Record<string, unknown>) => string | null, sql: string, arg: (o: any) => unknown, say: (n: number, o: any) => string, done: (o: any) => string): ActionDef => ({
    minLevel: "member",
    async validate(payload, db) {
        const o = obj(payload);
        if (!o || !Number.isInteger(o.day) || (o.day as number) <= 0) return bad("jour invalide");
        const e = check(o);
        if (e) return bad(e);
        const n = await dayNumber(db, o.day as number);
        if (n === undefined) return bad("jour inexistant");
        return { ok: true, payload: o, summary: say(n, o) };
    },
    async run(env, o) {
        const r = await env.DB.prepare(sql).bind(arg(o), new Date(Date.now()).toISOString(), o.day).run();
        if (r.meta?.changes === 0) throw new Error("jour inexistant");
        return done(o);
    },
});

export const ACTIONS: Record<string, ActionDef> = {
    day_set_open: dayDef(
        o => (typeof o.open === "boolean" ? null : "open doit être booléen"),
        "UPDATE t_ramadan_days SET is_open=?, updated_at=? WHERE id=?", o => (o.open ? 1 : 0),
        (n, o) => `${o.open ? "Ouvrir" : "Fermer"} le jour ${n} aux inscriptions`,
        o => (o.open ? "jour ouvert" : "jour fermé"),
    ),
    day_set_capacity: dayDef(
        o => (Number.isInteger(o.capacity) && (o.capacity as number) >= 0 && (o.capacity as number) <= 2000 ? null : "capacité : entier entre 0 et 2000"),
        "UPDATE t_ramadan_days SET capacity=?, updated_at=? WHERE id=?", o => o.capacity,
        (n, o) => `Fixer la capacité du jour ${n} à ${o.capacity}`,
        o => `capacité fixée à ${o.capacity}`,
    ),
    site_pr: {
        minLevel: "admin",
        validate(payload) {
            const o = obj(payload);
            if (!o || typeof o.title !== "string" || !o.title.trim() || o.title.length > 120) return bad("titre : 1 à 120 caractères");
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
            return { ok: true, payload: { title: o.title, files: clean }, summary: `Ouvrir une PR « ${o.title} » (${files.length} fichier${files.length > 1 ? "s" : ""})` };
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

export async function validateAction(kind: string, payload: unknown, level: "member" | "admin", db: D1Like): Promise<Valid> {
    const def = Object.prototype.hasOwnProperty.call(ACTIONS, kind) ? ACTIONS[kind] : undefined;
    if (!def) return bad("action inconnue : " + kind);
    if (def.minLevel === "admin" && level !== "admin") return bad("réservé aux admins");
    return def.validate(payload, db);
}
