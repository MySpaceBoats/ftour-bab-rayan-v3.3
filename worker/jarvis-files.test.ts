import { describe, expect, it } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import { MAX_FILE, appendFile, cleanName, deleteFile, listFiles, readFile, saveFile } from "./jarvis-files";
import { validateAction } from "./jarvis-registry";

function bucket() {
    const m = new Map<string, Uint8Array>();
    return { m, put: async (k: string, v: Uint8Array) => { m.set(k, v); }, get: async (k: string) => (m.has(k) ? { body: new Blob([m.get(k)!]).stream() } : null), delete: async (k: string) => { m.delete(k); } };
}
const bytes = (s: string) => new TextEncoder().encode(s);

describe("espace de stockage", () => {
    it("cleanName : pas de chemin ni de caractères de contrôle", () => {
        expect(cleanName("../../etc/pass\nwd")).toBe("passwd");
        expect(cleanName("")).toBe("fichier");
        expect(cleanName("C:\\x\\rapport.pdf")).toBe("rapport.pdf");
    });
    it("dépose, liste, lit par tranches, supprime", async () => {
        const db = fakeWaDb(), env = { JARVIS_FILES: bucket() };
        const r = await saveFile(env, db, { name: "notes.md", bytes: bytes("a".repeat(13_000)), mime: "text/markdown", source: "jarvis", note: "essai" }, 1000);
        expect(await listFiles(db)).toContain(`#${r.id} · notes.md`);
        expect(await listFiles(db, "essai")).toContain("notes.md");
        expect(await listFiles(db, "zzz")).not.toContain("notes.md");
        const p1 = await readFile(env, db, r.id), p2 = await readFile(env, db, r.id, 12_000);
        expect(p1).toContain("offset 12000"); expect(p2).not.toContain("offset");
        expect(await deleteFile(env, db, r.id)).toContain("supprimé");
        expect(env.JARVIS_FILES.m.size).toBe(0);
        await expect(readFile(env, db, r.id)).rejects.toThrow(/introuvable/);
    });
    it("append : crée puis complète le même fichier, une seule copie", async () => {
        const db = fakeWaDb(), env = { JARVIS_FILES: bucket() };
        const a = await appendFile(env, db, "journal.md", "# 1\n", 1000), b = await appendFile(env, db, "journal.md", "# 2\n", 2000);
        expect(a.created).toBe(true); expect(b.created).toBe(false); expect(b.id).toBe(a.id); expect(b.size).toBe(8);
        expect(env.JARVIS_FILES.m.size).toBe(1);
        expect(await readFile(env, db, a.id)).toContain("# 1\n# 2\n");
        await expect(appendFile(env, db, "journal.md", "", 3000)).rejects.toThrow(/texte requis/);
    });
    it("binaire : informations seulement ; vide et trop gros refusés ; binding absent", async () => {
        const db = fakeWaDb(), env = { JARVIS_FILES: bucket() };
        const r = await saveFile(env, db, { name: "photo.jpg", bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", source: "whatsapp" }, 1);
        expect(await readFile(env, db, r.id)).toContain("binaire");
        await expect(saveFile(env, db, { name: "x", bytes: new Uint8Array(0), source: "jarvis" }, 1)).rejects.toThrow(/vide/);
        await expect(saveFile(env, db, { name: "x", bytes: new Uint8Array(MAX_FILE + 1), source: "jarvis" }, 1)).rejects.toThrow(/trop gros/);
        await expect(saveFile({}, db, { name: "x", bytes: bytes("a"), source: "jarvis" }, 1)).rejects.toThrow(/indisponible/);
    });
    it("file_delete : admin seulement, fichier existant", async () => {
        const db = fakeWaDb(), env = { JARVIS_FILES: bucket() };
        const r = await saveFile(env, db, { name: "a.txt", bytes: bytes("x"), source: "jarvis" }, 1);
        expect((await validateAction("file_delete", { id: r.id }, "admin", db)).ok).toBe(true);
        expect((await validateAction("file_delete", { id: r.id }, "member", db)).ok).toBe(false);
        expect((await validateAction("file_delete", { id: 999 }, "admin", db)).ok).toBe(false);
    });
});
