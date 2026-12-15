import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { chunks, ensureSchema, indexable, kbRepos, kbSearch, kbTick, redact } from "./repo-kb";
import type { D1Like, D1Stmt } from "./gallery-d1";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
function mem(): D1Like {
    const s = new DatabaseSync(":memory:");
    const st = (q: string, p: unknown[] = []): D1Stmt => ({ bind: (...v) => st(q, v), all: async () => ({ results: s.prepare(q).all(...(p as any[])) as any[] }), first: async () => (s.prepare(q).get(...(p as any[])) as any) ?? null, run: async () => s.prepare(q).run(...(p as any[])) });
    return { prepare: q => st(q), batch: async x => Promise.all(x.map(y => y.run())) };
}

describe("repo-kb", () => {
    it("indexable : texte seulement, jamais .env, clés, lockfiles, node_modules, gros fichiers", () => {
        expect(indexable("src/a.ts", 100)).toBe(true);
        for (const p of [".env", "x/.env.local", "id.pem", "package-lock.json", "node_modules/x/a.js", "dist/a.js", "logo.png"]) expect(indexable(p, 100)).toBe(false);
        expect(indexable("a.ts", 200_000)).toBe(false);
    });
    it("redact : masque les secrets, refuse clés privées et binaire", () => {
        expect(redact('const a = 1;\nconst API_KEY = "abcdefghijklmnop1234";')).toBe("const a = 1;\n[ligne masquée : secret possible]");
        expect(redact("ghp_" + "a".repeat(30))).toContain("masquée");
        expect(redact("-----BEGIN RSA PRIVATE KEY-----\nx")).toBeNull();
        expect(redact("a\0b")).toBeNull();
    });
    it("chunks : bornés et préfixés du chemin", () => {
        const c = chunks("a.ts", Array.from({ length: 500 }, (_, i) => "ligne " + i).join("\n"));
        expect(c.length).toBeGreaterThan(1);
        expect(c.every(x => x.startsWith("a.ts\n") && x.length < 2000)).toBe(true);
    });
    it("recherche : trouve, filtre par dépôt, mots absents => aucun résultat", async () => {
        const db = mem(); await ensureSchema(db);
        await db.prepare("INSERT INTO kb_fts(repo, path, body) VALUES (?, ?, ?)").bind("o/a", "src/pay.ts", "src/pay.ts\nexport function verifyStripeSignature() {}").run();
        await db.prepare("INSERT INTO kb_fts(repo, path, body) VALUES (?, ?, ?)").bind("o/b", "x.md", "x.md\nrien à voir").run();
        expect(await kbSearch(db, "stripe signature")).toContain("o/a:src/pay.ts");
        expect(await kbSearch(db, "stripe", "o/b")).toMatch(/^aucun résultat/);
        expect(await kbSearch(db, "inexistant")).toMatch(/^aucun résultat/);
        await expect(kbSearch(db, "!!")).rejects.toThrow();
    });
    it("tick : sans GITHUB_OWNERS ne fait rien ; fiches vides au départ", async () => {
        const db = mem();
        expect(await kbTick({} as any, db, 0)).toBeNull();
        expect(await kbRepos(db)).toMatch(/aucun dépôt/);
    });
});

describe("kbTick avec GitHub simulé", () => {
    afterEach(() => vi.unstubAllGlobals());
    const b64 = (t: string) => Buffer.from(t).toString("base64");
    it("découvre, indexe, masque les secrets, ignore .env, puis ne refait rien", async () => {
        const files: Record<string, string> = { sa: "export const stripeWebhook = 1;", sb: "TOKEN=abcdefghijklmnop1234567", sc: "# Projet\nUn site.", sd: "SECRET=zzzzzzzzzzzzzzzzzz" };
        const f = vi.fn(async (u: string) => {
            const url = String(u);
            const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
            if (url.includes("/user/repos")) return ok([{ full_name: "me/app", owner: { login: "me" }, default_branch: "main", pushed_at: "t1" }, { full_name: "other/x", owner: { login: "other" }, default_branch: "main", pushed_at: "t" }]);
            if (url.includes("/git/trees/")) return ok({ tree: [{ type: "blob", path: "src/pay.ts", sha: "sa", size: 10 }, { type: "blob", path: "conf.ts", sha: "sb", size: 10 }, { type: "blob", path: "README.md", sha: "sc", size: 10 }, { type: "blob", path: ".env", sha: "sd", size: 10 }] });
            const m = /git\/blobs\/(\w+)/.exec(url);
            if (m) return ok({ content: b64(files[m[1]]) });
            return new Response("{}", { status: 404 });
        });
        vi.stubGlobal("fetch", f);
        const db = mem(), env = { GITHUB_OWNERS: "me", GITHUB_TOKEN: "t" } as any;
        expect(await kbTick(env, db, 1e12)).toBe("me/app");
        expect(await kbSearch(db, "stripe webhook")).toContain("me/app:src/pay.ts");
        expect(await kbSearch(db, "abcdefghijklmnop")).toMatch(/^aucun résultat/); // secret masqué
        expect(await kbSearch(db, "zzzzzzzz")).toMatch(/^aucun résultat/);          // .env jamais lu
        expect(await kbRepos(db)).toContain("me/app · done · 3 fichiers");
        expect(await kbRepos(db)).not.toContain("other/x");
        const calls = f.mock.calls.length;
        expect(await kbTick(env, db, 1e12 + 2000)).toBeNull(); // rien à faire : aucun appel de plus
        expect(f.mock.calls.length).toBe(calls);
    });
});
