// Coffre Obsidian de Jarvis : export quotidien (cron) de sa mémoire Cloudflare (D1 + R2) vers le dépôt GitHub privé MySpaceBoats/jarvis-memory.
// Une note Markdown par élément, liens [[wiki]] (personnes, dépôts) => graphe Obsidian / Graphify. Tout vit sous « memoire/ » (régénéré à chaque export) ;
// le reste du dépôt (tes notes) n'est jamais touché. Les conversations en opt-out d'historique sont exclues. Un seul commit via l'API Git Data.
import type { D1Like } from "./gallery-d1";
import { ghApi, type GhEnv } from "./superassistant-tools";

export const VAULT_REPO = "MySpaceBoats/jarvis-memory", MAX_BYTES = 12_000_000;
const D = "memoire/";

const slug = (s: string, n = 50) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, n) || "x";
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const link = (name: string) => `[[${String(name).replace(/[\[\]|#^\\/]/g, " ").trim().slice(0, 60) || "inconnu"}]]`;
const oneLine = (s: string) => String(s).replace(/\s+/g, " ").trim();
const md = (tags: string[], extra: Record<string, string | number | undefined>, body: string) =>
    `---\ntags: [${tags.join(", ")}]\n${Object.entries(extra).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n${body}\n`;

async function rows<T = any>(db: D1Like, sql: string): Promise<T[]> {
    try { return (await db.prepare(sql).all<T>()).results; } catch { return []; } // table absente (module pas encore utilisé) : section vide
}

export async function buildVault(db: D1Like): Promise<Map<string, string>> {
    const f = new Map<string, string>();
    const people = await rows<{ name: string; level: string }>(db, "SELECT name, level FROM wa_member");
    const stats: Record<string, number> = {};
    for (const p of people) f.set(`${D}Personnes/${slug(p.name)}.md`, md(["personne"], { niveau: p.level }, `# ${p.name}\nNiveau : ${p.level}. Retrouve ses notes, tâches et messages dans le graphe (liens entrants).`));

    const notes = await rows<any>(db, "SELECT id, text, author, created_at FROM pm_notes ORDER BY id");
    for (const n of notes) f.set(`${D}Notes/${day(n.created_at)}-${n.id}.md`, md(["note"], { auteur: n.author, date: day(n.created_at) }, `${n.author ? "Par " + link(n.author) + "\n\n" : ""}${n.text}`));
    stats.Notes = notes.length;
    const tasks = await rows<any>(db, "SELECT id, title, assignee, due_at, status, created_at FROM pm_tasks ORDER BY id");
    for (const t of tasks) f.set(`${D}Taches/${t.id}-${slug(t.title)}.md`, md(["tache", t.status], { echeance: t.due_at ? day(t.due_at) : undefined, statut: t.status }, `# ${oneLine(t.title)}\n${t.assignee ? "Responsable : " + link(t.assignee) : ""}`));
    stats.Taches = tasks.length;
    const events = await rows<any>(db, "SELECT id, title, starts_at, ends_at, notes FROM pm_events ORDER BY id");
    for (const e of events) f.set(`${D}Evenements/${day(e.starts_at)}-${e.id}-${slug(e.title)}.md`, md(["evenement"], { debut: day(e.starts_at) + " " + hm(e.starts_at), fin: e.ends_at ? day(e.ends_at) + " " + hm(e.ends_at) : undefined }, `# ${oneLine(e.title)}\n${e.notes ?? ""}`));
    stats.Evenements = events.length;
    const rem = await rows<any>(db, "SELECT id, text, due_at, status FROM pm_reminders ORDER BY id");
    for (const r of rem) f.set(`${D}Rappels/${day(r.due_at)}-${r.id}.md`, md(["rappel", r.status], { echeance: day(r.due_at) + " " + hm(r.due_at), statut: r.status }, oneLine(r.text)));
    stats.Rappels = rem.length;

    const repos = await rows<any>(db, "SELECT repo, status, files, pushed_at, tops, readme FROM kb_repo ORDER BY repo");
    for (const r of repos) f.set(`${D}Depots/${slug(r.repo.replace("/", "-"), 70)}.md`, md(["depot"], { depot: r.repo, etat: r.status, fichiers: r.files, dernier_push: r.pushed_at }, `# ${r.repo}\nDossiers : ${r.tops ?? "?"}\n\n${r.readme ?? ""}`));
    stats.Depots = repos.length;
    const files = await rows<any>(db, "SELECT id, name, mime, size, source, note, created_at FROM jv_file ORDER BY id");
    for (const x of files) f.set(`${D}Fichiers/${x.id}-${slug(x.name)}.md`, md(["fichier"], { nom: x.name, type: x.mime, taille_ko: Math.ceil(x.size / 1000), origine: x.source, date: day(x.created_at) }, `# ${x.name}\n${x.note ?? ""}\nContenu dans le stockage R2 (files_list, file_read), numéro ${x.id}.`));
    stats.Fichiers = files.length;

    // Historique WhatsApp : un fichier par conversation et par mois, conversations en opt-out exclues ; plus récent d'abord jusqu'au plafond.
    const names = new Map((await rows<{ jid: string; name: string }>(db, "SELECT jid, name FROM wa_contacts")).map(c => [c.jid, c.name]));
    const off = new Set((await rows<{ chat_jid: string }>(db, "SELECT chat_jid FROM wa_chat_history WHERE enabled=0")).map(r => r.chat_jid));
    const hist = (await rows<any>(db, "SELECT chat_jid, sender_name, text, ts FROM wa_history ORDER BY ts DESC LIMIT 200000")).filter(h => !off.has(h.chat_jid));
    const buckets = new Map<string, { title: string; lines: string[] }>();
    for (const h of hist) {
        const title = names.get(h.chat_jid) || h.chat_jid.split("@")[0], key = `${D}WhatsApp/${slug(title)}-${slug(h.chat_jid.split("@")[0], 14)}/${day(h.ts).slice(0, 7)}.md`;
        const b = buckets.get(key) ?? { title, lines: [] };
        b.lines.push(`- ${day(h.ts)} ${hm(h.ts)} ${link(h.sender_name || "inconnu")} : ${oneLine(h.text).slice(0, 600)}`);
        buckets.set(key, b);
    }
    let size = 0;
    for (const [k, b] of buckets) { // les mois les plus récents ont été vus en premier
        const body = md(["whatsapp"], { conversation: b.title }, `# ${b.title} — ${k.slice(-10, -3)}\n${b.lines.reverse().join("\n")}`);
        if ((size += body.length) > MAX_BYTES) break;
        f.set(k, body);
    }
    stats.WhatsApp = buckets.size;
    f.set(`${D}Jarvis.md`, md(["index"], { genere: new Date().toISOString().slice(0, 16) }, `# Mémoire de Jarvis\nExport automatique (chaque nuit) de la mémoire Cloudflare : ne pas éditer ce dossier, écris tes notes en dehors de \`memoire/\`.\n\n${Object.entries(stats).map(([k, n]) => `- ${k} : ${n}`).join("\n")}\n\nPersonnes : ${people.map(p => link(p.name)).join(" ")}\n`));
    return f;
}

/** Un commit unique (blobs inline dans l'arbre) sur la branche par défaut ; rien n'est commité si l'arbre est identique. */
export async function pushVault(env: GhEnv, files: Map<string, string>, now: number): Promise<string> {
    const repo = (env as { VAULT_REPO?: string }).VAULT_REPO || VAULT_REPO, e = { ...env, GITHUB_REPO: repo };
    const info = await ghApi(e, `/repos/${repo}`), branch = info.default_branch as string;
    const head = await ghApi(e, `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`), parent = head.object.sha as string;
    const base = (await ghApi(e, `/repos/${repo}/git/commits/${parent}`)).tree.sha as string;
    const tree = await ghApi(e, `/repos/${repo}/git/trees`, { method: "POST", body: JSON.stringify({ base_tree: base, tree: [...files].map(([path, content]) => ({ path, mode: "100644", type: "blob", content })) }) });
    if (tree.sha === base) return "inchangé";
    const c = await ghApi(e, `/repos/${repo}/git/commits`, { method: "POST", body: JSON.stringify({ message: `jarvis: export de la mémoire ${new Date(now).toISOString().slice(0, 10)} (${files.size} notes)`, tree: tree.sha, parents: [parent] }) });
    await ghApi(e, `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, { method: "PATCH", body: JSON.stringify({ sha: c.sha }) });
    return `${files.size} notes, commit ${String(c.sha).slice(0, 7)}`;
}

export async function exportVault(env: GhEnv, db: D1Like, now: number): Promise<string> {
    if (!(env.GITHUB_OWNERS ?? "").trim()) return "ignoré : GITHUB_OWNERS absent";
    return pushVault(env, await buildVault(db), now);
}
