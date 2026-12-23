import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SITE_OWNER_PHONE, siteTools } from "./jarvis-site";

const ENV = { GITHUB_TOKEN: "t" };
const owner = { phone: SITE_OWNER_PHONE, name: "Reda", level: "admin" as const };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });
const publish = (a: object, env: object = ENV, actor = owner) => siteTools(env, actor).find(t => t.name === "site_publish")!.run(a);

describe("site ThreeFields", () => {
    it("seul le compte admin du propriétaire reçoit les outils (et seulement avec GitHub configuré)", () => {
        expect(siteTools(ENV, owner).map(t => t.name)).toEqual(["site_list_files", "site_read_file", "site_publish"]);
        expect(siteTools(ENV, { ...owner, phone: "212600000000" })).toEqual([]);
        expect(siteTools(ENV, { ...owner, level: "member" })).toEqual([]);
        expect(siteTools({}, owner)).toEqual([]);
    });

    it("publie directement sur main du dépôt ThreeFields, sans PR ni confirmation", async () => {
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            new Response(JSON.stringify(init?.method === "PUT" ? { commit: { sha: "abcdef123" } } : {}), { status: init?.method === "PUT" ? 200 : 404 }));
        const out = await publish({ message: "titre", files: [{ path: "docs/index.html", content: "<p>x</p>" }] });
        expect(String(out)).toContain("créé docs/index.html");
        const put = fetchMock.mock.calls.find(c => (c[1] as RequestInit)?.method === "PUT")!;
        expect(put[0]).toContain("/repos/MySpaceBoats/ThreeFields/contents/docs/index.html");
        expect(JSON.parse((put[1] as RequestInit).body as string)).toMatchObject({ branch: "main", message: "AI: jarvis: titre" });
        expect(fetchMock.mock.calls.every(c => !String(c[0]).includes("/pulls"))).toBe(true);
    });

    it("refuse workflows, .env, traversée, doublons et trop de fichiers sans aucun appel GitHub", async () => {
        for (const path of [".github/workflows/x.yml", ".env", "../x", "/etc/passwd", "a//b"])
            await expect(publish({ message: "m", files: [{ path, content: "x" }] })).rejects.toThrow();
        await expect(publish({ message: "m", files: [{ path: "a", content: "x" }, { path: "a", content: "y" }] })).rejects.toThrow("double");
        await expect(publish({ message: "m", files: [] })).rejects.toThrow();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
