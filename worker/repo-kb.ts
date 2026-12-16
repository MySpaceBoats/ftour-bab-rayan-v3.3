// Mémoire des dépôts GitHub de Jarvis : un cron indexe (FTS5, D1) le texte des dépôts des comptes GITHUB_OWNERS, 25 fichiers par minute au plus.
// Pas d'« entraînement » : Jarvis cherche dans cet index (kb_search) et lit les fiches (kb_repos). Secrets masqués, fichiers .env / clés exclus.
import type { D1Like } from "./gallery-d1";
import { READ_DENY, ghApi, type GhEnv } from "./superassistant-tools";

export const BATCH = 25, MAX_BYTES = 100_000, CHUNK = 1800, MAX_CHUNKS = 20, REDISCOVER_MS = 6 * 3600_000;
const TEXT_EXT = /\.(?:tsx?|jsx?|mjs|cjs|json|md|mdx|txt|sql|toml|ya?ml|css|scss|html?|py|sh|go|rs|rb|php|java|kt|swift|vue|svelte|astro|prisma|graphql|conf|ini)$/i;
const SKIP_PATH = /(?:^|\/)(?:node_modules|dist|build|coverage|\.next|\.wrangler|\.git|\.claude|\.claude-flow|graphify-out|vendor)\/|(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$|\.min\.(?:js|css)$|\.map$|(?:^|\/)\.env|\.(?:pem|key|p12|pfx)$/i;
const SECRET_LINE = /(?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key|authorization|bearer)["']?\s*[:=]\s*["']?[A-Za-z0-9_\-./+=]{12,}|\b(?:ghp_|github_pat_|sk_live_|sk-|xox[bp]-|AKIA)[A-Za-z0-9_\-]{10,}/i;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

export const indexable = (path: string, size: number): boolean => size <= MAX_BYTES && TEXT_EXT.test(path) && !SKIP_PATH.test(path) && !READ_DENY.test(path);

/** Texte prêt à indexer : null si le fichier contient une clé privée ou du binaire ; lignes à secret masquées. */
export function redact(text: string): string | null {
    if (text.includes("\0") || PRIVATE_KEY.test(text)) return null;
    return text.split("\n").map(l => (SECRET_LINE.test(l) ? "[ligne masquée : secret possible]" : l)).join("\n");
}

/** Morceaux d'au plus CHUNK caractères, coupés aux lignes, en tête le chemin (pour que la recherche le retrouve). */
export function chunks(path: string, text: string): string[] {
    const out: string[] = [];
    let cur = "";
    for (const line of text.split("\n")) {
        if (cur.length + line.length + 1 > CHUNK && cur) { out.push(cur); cur = ""; }
        cur += (cur ? "\n" : "") + line.slice(0, CHUNK);
        if (out.length >= MAX_CHUNKS) break;
    }
    if (cur && out.length < MAX_CHUNKS) out.push(cur);
    return out.map(c => path + "\n" + c);
}

export async function ensureSchema(db: D1Like): Promise<void> {
    for (const q of [
        "CREATE TABLE IF NOT EXISTS kb_repo (repo TEXT PRIMARY KEY, branch TEXT, pushed_at TEXT, status TEXT NOT NULL DEFAULT 'new', indexed_at INTEGER NOT NULL DEFAULT 0, files INTEGER NOT NULL DEFAULT 0, readme TEXT, tops TEXT)",
        "CREATE TABLE IF NOT EXISTS kb_file (repo TEXT NOT NULL, path TEXT NOT NULL, sha TEXT NOT NULL, PRIMARY KEY (repo, path))",
        "CREATE TABLE IF NOT EXISTS kb_meta (k TEXT PRIMARY KEY, v TEXT)",
    ]) await db.prepare(q).run();
    // trigram : « stripe » trouve verifyStripeSignature ; repli sur des mots entiers si D1 ne l'offre pas.
    const fts = (tok: string) => `CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(repo UNINDEXED, path UNINDEXED, body, tokenize = '${tok}')`;
    try { await db.prepare(fts("trigram")).run(); } catch { await db.prepare(fts("unicode61 remove_diacritics 2")).run(); }
}

const owners = (env: GhEnv) => (env.GITHUB_OWNERS ?? "").split(",").map(x => x.trim()).filter(Boolean);
const api = (env: GhEnv, repo: string, path: string) => ghApi({ ...env, GITHUB_REPO: repo }, path);

/** Liste les dépôts de chaque compte (le jeton du compte voit aussi les privés) ; nouveaux ou modifiés => à (ré)indexer. */
export async function discover(env: GhEnv, db: D1Like, now: number): Promise<number> {
    let n = 0;
    for (const o of owners(env)) {
        for (let page = 1; page <= 5; page++) {
            const list: any[] = await api(env, `${o}/_`, `/user/repos?affiliation=owner&per_page=100&page=${page}`).catch(() => []);
            for (const r of list.filter(x => String(x.owner?.login).toLowerCase() === o.toLowerCase())) {
                await db.prepare("INSERT INTO kb_repo(repo, branch, pushed_at, status) VALUES (?, ?, ?, 'new') ON CONFLICT(repo) DO UPDATE SET branch=excluded.branch, status=CASE WHEN kb_repo.pushed_at IS NOT excluded.pushed_at THEN 'stale' ELSE kb_repo.status END, pushed_at=excluded.pushed_at")
                    .bind(r.full_name, r.default_branch ?? "main", r.pushed_at ?? "").run();
                n++;
            }
            if (list.length < 100) break;
        }
    }
    await db.prepare("INSERT INTO kb_meta(k, v) VALUES ('discovered', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(String(now)).run();
    return n;
}

const b64utf8 = (b: string) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, "")), c => c.charCodeAt(0)));

/** Un pas d'indexation (appelé chaque minute) : au plus BATCH fichiers d'un seul dépôt. Renvoie le dépôt traité ou null. */
export async function kbTick(env: GhEnv, db: D1Like, now: number): Promise<string | null> {
    if (!owners(env).length) return null;
    await ensureSchema(db);
    const last = Number((await db.prepare("SELECT v FROM kb_meta WHERE k='discovered'").first<{ v: string }>())?.v ?? 0);
    if (now - last > REDISCOVER_MS) await discover(env, db, now);
    const r = await db.prepare("SELECT repo, branch FROM kb_repo WHERE status != 'done' ORDER BY indexed_at ASC LIMIT 1").first<{ repo: string; branch: string }>();
    if (!r) return null;

    const tree = await api(env, r.repo, `/repos/${r.repo}/git/trees/${encodeURIComponent(r.branch)}?recursive=1`).catch(() => null);
    if (!tree?.tree) { await db.prepare("UPDATE kb_repo SET indexed_at=?, status='error' WHERE repo=?").bind(now, r.repo).run(); return r.repo; } // vide ou inaccessible : on réessaie à la prochaine découverte
    const want = new Map<string, string>(tree.tree.filter((x: any) => x.type === "blob" && indexable(x.path, x.size ?? 0)).map((x: any) => [x.path, x.sha]));
    const have = new Map(((await db.prepare("SELECT path, sha FROM kb_file WHERE repo=?").bind(r.repo).all<{ path: string; sha: string }>()).results).map(x => [x.path, x.sha]));
    for (const p of have.keys()) if (!want.has(p)) { // fichier supprimé du dépôt
        await db.prepare("DELETE FROM kb_fts WHERE repo=? AND path=?").bind(r.repo, p).run(); // ponytail: balayage complet, acceptable à cette échelle
        await db.prepare("DELETE FROM kb_file WHERE repo=? AND path=?").bind(r.repo, p).run();
    }
    const todo = [...want].filter(([p, sha]) => have.get(p) !== sha);
    let readme: string | null = null;
    for (const [path, sha] of todo.slice(0, BATCH)) {
        let text: string | null = null;
        try { text = redact(b64utf8((await api(env, r.repo, `/repos/${r.repo}/git/blobs/${sha}`)).content ?? "")); } catch { /* blob illisible : on le note comme vu pour ne pas boucler */ }
        const pieces = text ? chunks(path, text) : [];
        await db.prepare("DELETE FROM kb_fts WHERE repo=? AND path=?").bind(r.repo, path).run();
        await db.batch([
            ...pieces.map(c => db.prepare("INSERT INTO kb_fts(repo, path, body) VALUES (?, ?, ?)").bind(r.repo, path, c)),
            db.prepare("INSERT INTO kb_file(repo, path, sha) VALUES (?, ?, ?) ON CONFLICT(repo, path) DO UPDATE SET sha=excluded.sha").bind(r.repo, path, sha),
        ]);
        if (text && /^readme(\.md)?$/i.test(path)) readme = text.slice(0, 1500);
    }
    const left = todo.length - BATCH;
    const tops = [...new Set(tree.tree.map((x: any) => String(x.path).split("/")[0]))].filter(t => !SKIP_PATH.test(t + "/")).slice(0, 25).join(", ");
    await db.prepare(`UPDATE kb_repo SET indexed_at=?, status=?, files=?, tops=?${readme ? ", readme=?" : ""} WHERE repo=?`)
        .bind(...[now, left > 0 ? "partial" : "done", want.size, tops, ...(readme ? [readme] : []), r.repo]).run();
    return r.repo;
}

const words = (q: string) => q.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9_]+/).filter(w => w.length >= 2).slice(0, 8);

/** Recherche plein texte (bm25) : tous les mots d'abord, sinon l'un d'eux. Contenu tiers : DONNÉES. */
export async function kbSearch(db: D1Like, query: string, repo?: string): Promise<string> {
    await ensureSchema(db);
    const w = words(query);
    if (!w.length) throw new Error("requête vide");
    const run = async (op: string) => (await db.prepare(`SELECT repo, path, snippet(kb_fts, 2, '«', '»', '…', 28) AS s FROM kb_fts WHERE kb_fts MATCH ?${repo ? " AND repo = ?" : ""} ORDER BY bm25(kb_fts) LIMIT 8`)
        .bind(...[w.map(x => `"${x}"`).join(op), ...(repo ? [repo] : [])]).all<{ repo: string; path: string; s: string }>()).results;
    let rows = await run(" AND ");
    if (!rows.length && w.length > 1) rows = await run(" OR ");
    return rows.map(x => `${x.repo}:${x.path}\n${x.s.replace(/\s+/g, " ").slice(0, 400)}`).join("\n---\n") || "aucun résultat (le dépôt est peut-être pas encore indexé : voir kb_repos)";
}

export async function kbRepos(db: D1Like): Promise<string> {
    await ensureSchema(db);
    const rows = (await db.prepare("SELECT repo, status, files, pushed_at, tops, readme FROM kb_repo ORDER BY repo").all<any>()).results;
    return rows.map(x => `${x.repo} · ${x.status} · ${x.files} fichiers · dernier push ${x.pushed_at || "?"}\n  dossiers : ${x.tops || "?"}\n  ${String(x.readme ?? "").replace(/\s+/g, " ").slice(0, 300)}`).join("\n") || "aucun dépôt indexé pour l'instant (le cron démarre à la prochaine minute)";
}

/** Carte des projets pour le prompt : une ligne par dépôt indexé (nom : début du README, sinon dossiers racine). Jamais bloquant. */
export async function projectMap(db: D1Like): Promise<string> {
    try {
        const rows = (await db.prepare("SELECT repo, readme, tops FROM kb_repo WHERE status!='error' AND files>0 ORDER BY repo").all<{ repo: string; readme: string | null; tops: string | null }>()).results;
        if (!rows.length) return "";
        const line = (r: { repo: string; readme: string | null; tops: string | null }) => {
            const t = (r.readme ?? "").split("\n").map(x => x.replace(/^[#>*\s-]+/, "").trim()).find(x => x.length > 12) ?? "";
            return `${r.repo.split("/")[1]} : ${(t || r.tops || "").slice(0, 90)}`;
        };
        return `Carte de tes projets (dépôts indexés ; ${rows.length}) :\n${rows.map(line).join("\n")}\n`;
    } catch { return ""; }
}
