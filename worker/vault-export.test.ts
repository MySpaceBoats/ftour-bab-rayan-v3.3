import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import { buildVault, exportVault } from "./vault-export";

describe("coffre Obsidian", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("une note par élément, liens vers les personnes, opt-out exclu, sans téléphone", async () => {
        const db = fakeWaDb();
        await db.prepare("INSERT INTO wa_member(phone, name, level) VALUES ('212600000001', 'Sara', 'admin')").run();
        await db.prepare("INSERT INTO pm_notes(text, author, created_at) VALUES ('Penser au ftour', 'Sara', 1700000000000)").run();
        await db.prepare("INSERT INTO pm_tasks(title, assignee, status, created_at) VALUES ('Appeler le traiteur', 'Sara', 'open', 1700000000000)").run();
        await db.prepare("INSERT INTO wa_history(chat_jid, wa_id, phone, sender_name, text, ts, created_at) VALUES ('g1@g.us', 'a', '212600000001', 'Sara', 'bonjour', 1700000000000, 1)").run();
        await db.prepare("INSERT INTO wa_history(chat_jid, wa_id, phone, sender_name, text, ts, created_at) VALUES ('g2@g.us', 'b', '212600000002', 'Ali', 'secret', 1700000000000, 1)").run();
        await db.prepare("INSERT INTO wa_chat_history(chat_jid, enabled, enabled_at) VALUES ('g2@g.us', 0, 1)").run();
        const f = await buildVault(db), all = [...f.values()].join("\n");
        expect([...f.keys()]).toEqual(expect.arrayContaining(["memoire/Jarvis.md", "memoire/Personnes/sara.md"]));
        expect(all).toContain("Par [[Sara]]");
        expect(all).toContain("Responsable : [[Sara]]");
        expect(all).not.toContain("bonjour");  // aucun message WhatsApp exporté
        expect(all).not.toContain("secret");      // conversation en opt-out
        expect(all).not.toContain("212600000001"); // aucun numéro de téléphone
        expect([...f.keys()].some(k => k.startsWith("memoire/WhatsApp/"))).toBe(false);
    });
    it("exportVault : sans GITHUB_OWNERS rien ; un seul commit ; arbre identique => inchangé", async () => {
        const db = fakeWaDb();
        expect(await exportVault({} as any, db, 1)).toMatch(/ignoré/);
        let treeSha = "t2";
        const calls: string[] = [];
        vi.stubGlobal("fetch", vi.fn(async (u: string, o?: RequestInit) => {
            const url = String(u), ok = (j: unknown) => new Response(JSON.stringify(j));
            calls.push((o?.method ?? "GET") + " " + url.replace("https://api.github.com/repos/MySpaceBoats/jarvis-memory", ""));
            if (url.endsWith("/jarvis-memory")) return ok({ default_branch: "main" });
            if (url.includes("/git/ref/heads/")) return ok({ object: { sha: "c1" } });
            if (url.includes("/git/commits/c1")) return ok({ tree: { sha: "t1" } });
            if (url.endsWith("/git/trees")) return ok({ sha: treeSha });
            if (url.endsWith("/git/commits")) return ok({ sha: "c2abcdef" });
            if (url.includes("/git/refs/heads/")) return ok({});
            return new Response("{}", { status: 404 });
        }));
        const env = { GITHUB_OWNERS: "MySpaceBoats", GITHUB_TOKEN: "t" } as any;
        expect(await exportVault(env, db, 1700000000000)).toMatch(/commit c2abcde/);
        expect(calls.filter(c => c.startsWith("POST") || c.startsWith("PATCH")).length).toBe(3); // arbre, commit, référence
        treeSha = "t1";
        calls.length = 0;
        expect(await exportVault(env, db, 1700000000000)).toBe("inchangé");
        expect(calls.some(c => c.includes("/git/commits") && c.startsWith("POST"))).toBe(false);
    });
});
