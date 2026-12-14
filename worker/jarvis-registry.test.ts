import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import { ACTIONS, validateAction } from "./jarvis-registry";

const setup = async () => {
    const db = fakeWaDb();
    await db.prepare("CREATE TABLE t_ramadan_days (id INTEGER PRIMARY KEY, day_number INTEGER, edition INTEGER, date TEXT, capacity INTEGER, registered_count INTEGER, is_open INTEGER, updated_at TEXT)").run();
    // édition 12 : jours 12 (id 7) et 13 (id 8) ; édition 11 : jour 12 (id 3), même day_number
    await db.prepare("INSERT INTO t_ramadan_days VALUES (7,12,12,'2027-02-28',100,40,1,NULL),(8,13,12,'2027-03-01',100,0,1,NULL),(3,12,11,'2026-03-01',100,0,1,NULL)").run();
    return db;
};
const row = async (db: any, id: number) => await db.prepare("SELECT * FROM t_ramadan_days WHERE id=?").bind(id).first();
const env = (db: any) => ({ GITHUB_TOKEN: "tok", GITHUB_REPO: "o/r", DB: db });
afterEach(() => vi.unstubAllGlobals());

describe("registre", () => {
    it("clés exactes", () => expect(Object.keys(ACTIONS)).toEqual(["day_set_open", "day_set_capacity", "site_pr"]));
    it("kind inconnu refusé", async () => {
        expect((await validateAction("nope", {}, "admin", await setup())).ok).toBe(false);
    });
    it("capacité invalide refusée", async () => {
        const db = await setup();
        for (const capacity of [-5, 2001, 1.5]) expect((await validateAction("day_set_capacity", { day_number: 12, capacity }, "member", db)).ok).toBe(false);
    });
    it("jour inexistant refusé", async () => {
        const db = await setup();
        expect((await validateAction("day_set_open", { day_number: 99, open: false }, "member", db)).ok).toBe(false);
        expect((await validateAction("day_set_capacity", { day_number: 99, capacity: 5 }, "member", db)).ok).toBe(false);
    });
    it("day_set_open ferme la bonne ligne seulement, résumé lisible", async () => {
        const db = await setup();
        const v = await validateAction("day_set_open", { day_number: 12, open: false }, "member", db);
        expect(v).toMatchObject({ ok: true, summary: "Fermer le jour 12 (édition 12, 2027-02-28) aux inscriptions" });
        if (!v.ok) throw 0;
        await ACTIONS.day_set_open.run(env(db), v.payload);
        const a = await row(db, 7), b = await row(db, 8);
        expect(a.is_open).toBe(0);
        expect(typeof a.updated_at).toBe("string");
        expect(Number.isNaN(Date.parse(a.updated_at))).toBe(false);
        expect(b.is_open).toBe(1);
        expect((await row(db, 3)).is_open).toBe(1);
    });
    it("édition explicite: même day_number, seule la bonne ligne change; re-résolution dans run", async () => {
        const db = await setup();
        const v = await validateAction("day_set_capacity", { day_number: 12, edition: 11, capacity: 30 }, "member", db);
        expect(v).toMatchObject({ ok: true, summary: "Fixer la capacité du jour 12 (édition 11, 2026-03-01) à 30" });
        if (!v.ok) throw 0;
        await ACTIONS.day_set_capacity.run(env(db), v.payload);
        expect((await row(db, 3)).capacity).toBe(30);
        expect((await row(db, 7)).capacity).toBe(100);
        await db.prepare("DELETE FROM t_ramadan_days WHERE id=3").run();
        await expect(ACTIONS.day_set_capacity.run(env(db), v.payload)).rejects.toThrow("jour inexistant");
    });
    it("payloads invalides: day (ancien schéma), day_number<1, edition invalide", async () => {
        const db = await setup();
        for (const p of [{ day: 7, open: true }, { day_number: 0, open: true }, { day_number: 1.5, open: true }, { day_number: 12, edition: 0, open: true }])
            expect((await validateAction("day_set_open", p, "member", db)).ok, JSON.stringify(p)).toBe(false);
    });
    it("capacité sous les inscrits: avertissement", async () => {
        const db = await setup();
        const v = await validateAction("day_set_capacity", { day_number: 12, capacity: 10 }, "member", db);
        expect(v).toMatchObject({ ok: true, summary: expect.stringContaining("(attention : 40 déjà inscrits)") });
        const w = await validateAction("day_set_capacity", { day_number: 12, capacity: 40 }, "member", db);
        expect(w).toMatchObject({ ok: true, summary: expect.not.stringContaining("attention") });
    });
    it("site_pr: titre avec contrôle refusé; markdown neutralisé; chemins listés et tronqués", async () => {
        const db = await setup();
        for (const title of ["a\nb", "a\rb", "a\tb", "a\u0000b", "a\u001fb"])
            expect((await validateAction("site_pr", { title, files: [{ path: "a.md", content: "x" }] }, "admin", db)).ok, JSON.stringify(title)).toBe(false);
        const long = "d/" + "x".repeat(100) + ".md";
        const v = await validateAction("site_pr", { title: "*gras* _i_ ~s~ `c`", files: [{ path: "a_b.md", content: "x" }, { path: long, content: "y" }] }, "admin", db);
        if (!v.ok) throw 0;
        expect(v.summary).not.toMatch(/[*_~`]/);
        expect(v.summary).toContain("a b.md");
        expect(v.summary).toContain(long.slice(0, 80));
        expect(v.summary).not.toContain(long.slice(0, 81));
        expect((v.payload as any).title).toBe("*gras* _i_ ~s~ `c`");
    });
    it("day_set_capacity met à jour", async () => {
        const db = await setup();
        const v = await validateAction("day_set_capacity", { day_number: 13, capacity: 250 }, "member", db);
        if (!v.ok) throw 0;
        await ACTIONS.day_set_capacity.run(env(db), v.payload);
        expect((await row(db, 8)).capacity).toBe(250);
        expect((await row(db, 7)).capacity).toBe(100);
    });
    it("site_pr refusé pour member", async () => {
        expect((await validateAction("site_pr", { title: "t", files: [{ path: "a.md", content: "x" }] }, "member", await setup())).ok).toBe(false);
    });
    it("site_pr: chemins interdits refusés sans requête GitHub", async () => {
        const f = vi.fn(); vi.stubGlobal("fetch", f);
        const db = await setup();
        for (const path of [".github/workflows/ci.yml", ".env", "a/.env.local", "/etc/passwd", "../x", "./.github/workflows/x.yml", ".git/config", "a\\b"]) {
            const v = await validateAction("site_pr", { title: "t", files: [{ path, content: "x" }] }, "admin", db);
            expect(v.ok, path).toBe(false);
        }
        const p = { title: "t", files: [{ path: ".github/workflows/ci.yml", content: "x" }] };
        await expect(ACTIONS.site_pr.run(env(db), p)).rejects.toThrow();
        expect(f).not.toHaveBeenCalled();
    });
    it("site_pr: bornes", async () => {
        const db = await setup();
        const ok = { path: "a.md", content: "x" };
        expect((await validateAction("site_pr", { title: "t", files: [] }, "admin", db)).ok).toBe(false);
        expect((await validateAction("site_pr", { title: "t", files: Array(6).fill(ok) }, "admin", db)).ok).toBe(false);
        expect((await validateAction("site_pr", { title: "x".repeat(121), files: [ok] }, "admin", db)).ok).toBe(false);
        expect((await validateAction("site_pr", { title: "t", files: [{ path: "a.md", content: "x".repeat(100001) }] }, "admin", db)).ok).toBe(false);
    });
    it("site_pr valide: branche, écritures, PR dans l'ordre; jamais d'écriture sur main", async () => {
        const calls: { url: string; method: string; body: any }[] = [];
        vi.stubGlobal("fetch", vi.fn(async (url: string, o: any = {}) => {
            const method = o.method || "GET", body = o.body ? JSON.parse(o.body) : null;
            calls.push({ url, method, body });
            let j: any = {};
            if (url.includes("/git/ref/heads/main")) j = { object: { sha: "abc" } };
            else if (url.includes("/contents/") && method === "GET") return new Response('{"message":"Not Found"}', { status: 404 });
            else if (url.includes("/contents/")) j = { commit: { sha: "1234567890" } };
            else if (url.endsWith("/pulls")) j = { number: 5, html_url: "https://github.com/o/r/pull/5" };
            return new Response(JSON.stringify(j), { status: 200 });
        }));
        const db = await setup();
        const v = await validateAction("site_pr", { title: "Titre", files: [{ path: "a.md", content: "x" }, { path: "b/c.md", content: "y" }] }, "admin", db);
        expect(v).toMatchObject({ ok: true, summary: "Ouvrir une PR « Titre » (2 fichiers : a.md, b/c.md)" });
        if (!v.ok) throw 0;
        const out = await ACTIONS.site_pr.run(env(db), v.payload);
        expect(out).toContain("https://github.com/o/r/pull/5");
        const w = calls.filter(c => c.method !== "GET");
        expect(w[0].url).toMatch(/git\/refs$/);
        const branch = w[0].body.ref.replace("refs/heads/", "");
        expect(branch).toMatch(/^ai\/jarvis-\d+$/);
        expect(w.slice(1, 3).every(c => c.method === "PUT" && c.body.branch === branch)).toBe(true);
        expect(w[3].url).toMatch(/pulls$/);
        expect(w[3].body).toMatchObject({ head: branch, base: "main" });
        expect(w.some(c => c.method === "PUT" && c.body.branch === "main")).toBe(false);
    });
});
