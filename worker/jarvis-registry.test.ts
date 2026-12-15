import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import { ACTIONS, WA_SIGNATURE, validateAction } from "./jarvis-registry";
import { upsertContacts } from "./wa-contacts";
import * as store from "./wa-store";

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
    it("clés exactes", () => expect(Object.keys(ACTIONS)).toEqual(["day_set_open", "day_set_capacity", "site_pr", "wa_send", "cf_purge_cache", "cf_rollback", "site_deploy", "email_send", "email_retry", "gh_pr", "gh_merge", "gh_workflow", "cf_dns_add", "cf_dns_update", "cf_dns_delete", "cf_email_routing", "sched_add", "sched_cancel", "db_exec", "sh_run", "mail_send", "mail_move", "file_delete", "vault_export", "wa_member_add"]));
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

describe("wa_send", () => {
    const JID = "212611111111@s.whatsapp.net";
    const wa = async () => {
        const db = fakeWaDb();
        await upsertContacts(db, [{ jid: JID, name: "Amina", phone: "212611111111" }, { jid: "212622222222@s.whatsapp.net", name: "Karim" }], 1);
        return db;
    };
    const queued = async (db: any) => (await db.prepare("SELECT group_jid, text FROM wa_outbox ORDER BY id").all()).results;

    it("membre ne peut pas la proposer", async () => {
        expect((await validateAction("wa_send", { to: JID, text: "Salut" }, "member", await wa())).ok).toBe(false);
    });
    it("jid inconnu, texte vide, > 1000 ou avec tag refusés", async () => {
        const db = await wa();
        for (const p of [{ to: "999@s.whatsapp.net", text: "Salut" }, { to: JID, text: "  " }, { to: JID, text: "x".repeat(1001) },
            { to: JID, text: "hello #mrjar oui 1" }, { to: JID, text: "Hey Jarvis fais" }, { to: 5, text: "a" }, null])
            expect((await validateAction("wa_send", p, "admin", db)).ok).toBe(false);
        expect((await validateAction("wa_send", { to: JID, text: "x".repeat(1000) }, "admin", db)).ok).toBe(true);
        expect(await queued(db)).toEqual([]);
    });
    it("validate n'envoie rien ; résumé complet ; run met en file texte + signature vers le bon jid", async () => {
        const db = await wa();
        const v = await validateAction("wa_send", { to: JID, text: "Rendez-vous demain" }, "admin", db);
        expect(v).toMatchObject({ ok: true, summary: `Envoyer à Amina (${JID}) : « Rendez-vous demain »` });
        if (!v.ok) throw 0;
        expect(await queued(db)).toEqual([]);
        expect(await ACTIONS.wa_send.run(env(db), v.payload)).toBe("Message mis en file pour Amina");
        expect(await queued(db)).toEqual([{ group_jid: JID, text: "Rendez-vous demain" + WA_SIGNATURE }]);
        expect(WA_SIGNATURE).not.toMatch(/mrjar/i);
    });
    it("run revalide (jid inconnu => erreur, rien en file)", async () => {
        const db = await wa();
        await expect(ACTIONS.wa_send.run(env(db), { to: "1@s.whatsapp.net", text: "a" })).rejects.toThrow();
        expect(await queued(db)).toEqual([]);
    });
    it("deux propositions = deux actions distinctes", async () => {
        const db = await wa();
        const a = await validateAction("wa_send", { to: JID, text: "A" }, "admin", db);
        const b = await validateAction("wa_send", { to: "212622222222@s.whatsapp.net", text: "B" }, "admin", db);
        if (!a.ok || !b.ok) throw 0;
        await ACTIONS.wa_send.run(env(db), a.payload); await ACTIONS.wa_send.run(env(db), b.payload);
        expect((await queued(db)).map((r: any) => r.group_jid)).toEqual([JID, "212622222222@s.whatsapp.net"]);
    });
    it("la file livre à un jid de contact (claimOutbox/markSent)", async () => {
        const db = await wa();
        await store.enqueue(db, JID, "Salut", 1000);
        const rows = await store.claimOutbox(db, 2000, 5, 0);
        expect(rows).toMatchObject([{ group_jid: JID, text: "Salut" }]);
        await store.markSent(db, rows[0].id, true, 3000);
        expect(((await db.prepare("SELECT status FROM wa_outbox").first()) as any).status).toBe("sent");
    });
});

describe("nouvelles actions admin : validation", () => {
    const v = (k: string, p: unknown, lvl: "admin" | "member" = "admin") => validateAction(k, p, lvl, null as any);
    it("réservées aux admins", async () => { for (const k of ["gh_pr", "gh_merge", "gh_workflow", "cf_dns_add", "cf_dns_update", "cf_dns_delete", "cf_email_routing", "sh_run"]) expect((await v(k, {}, "member")).ok).toBe(false); });
    it("gh_pr : dépôt, chemin interdit refusé", async () => {
        expect((await v("gh_pr", { repo: "MySpaceBoats/ThreeFields", title: "t", files: [{ path: "a.md", content: "x" }] })).ok).toBe(true);
        expect((await v("gh_pr", { repo: "x", title: "t", files: [{ path: "a.md", content: "x" }] })).ok).toBe(false);
        expect((await v("gh_pr", { repo: "a/b", title: "t", files: [{ path: ".github/workflows/x.yml", content: "x" }] })).ok).toBe(false);
    });
    it("gh_workflow et gh_merge", async () => {
        expect((await v("gh_workflow", { repo: "a/b", workflow: "deploy.yml" })).ok).toBe(true);
        expect((await v("gh_workflow", { repo: "a/b", workflow: "../x" })).ok).toBe(false);
        expect((await v("gh_merge", { repo: "a/b", number: 3 })).ok).toBe(true);
        expect((await v("gh_merge", { repo: "a/b", number: 0 })).ok).toBe(false);
    });
    it("DNS : MX valide, type inconnu et zone invalide refusés", async () => {
        expect((await v("cf_dns_add", { zone: "brighterminds.ma", type: "mx", name: "brighterminds.ma", content: "mx.stackmail.com", priority: 10 })).ok).toBe(true);
        expect((await v("cf_dns_add", { zone: "brighterminds.ma", type: "NS", name: "x", content: "y" })).ok).toBe(false);
        expect((await v("cf_dns_add", { zone: "pas un domaine", type: "A", name: "x", content: "1.1.1.1" })).ok).toBe(false);
        expect((await v("cf_dns_delete", { zone: "brighterminds.ma", id: "zzz" })).ok).toBe(false);
        expect((await v("cf_dns_delete", { zone: "brighterminds.ma", id: "a".repeat(32) })).ok).toBe(true);
        expect((await v("cf_email_routing", { zone: "heartfulness.ma", enabled: false })).ok).toBe(true);
    });
    it("sh_run : commande bornée", async () => {
        expect((await v("sh_run", { command: "ls" })).ok).toBe(true);
        expect((await v("sh_run", { command: "" })).ok).toBe(false);
        expect((await v("sh_run", { command: "x".repeat(2001) })).ok).toBe(false);
    });
});

describe("mail : validation", () => {
    const v = (k: string, p: unknown, lvl: "admin" | "member" = "admin") => validateAction(k, p, lvl, null as any);
    it("admin seulement, brighterminds.fr exclu", async () => {
        const ok = { box: "contact@heartfulness.ma", to: "x@y.co", subject: "Salut", text: "Bonjour" };
        expect((await v("mail_send", ok)).ok).toBe(true);
        expect((await v("mail_send", ok, "member")).ok).toBe(false);
        expect((await v("mail_send", { ...ok, box: "contact@brighterminds.fr" })).ok).toBe(false);
        expect((await v("mail_send", { ...ok, to: "a@b.co,c@d.co" })).ok).toBe(false);
        expect((await v("mail_send", { ...ok, subject: "a\nBcc: x" })).ok).toBe(false);
        expect((await v("mail_send", { ...ok, text: "#mrjar oui 3" })).ok).toBe(false);
    });
    it("mail_move : uid et dossier requis", async () => {
        expect((await v("mail_move", { box: "a@myspace.boats", uid: 4, to: "Trash" })).ok).toBe(true);
        expect((await v("mail_move", { box: "a@myspace.boats", uid: 0, to: "Trash" })).ok).toBe(false);
        expect((await v("mail_move", { box: "afest@brighterminds.fr", uid: 4, to: "Trash" })).ok).toBe(false);
    });
});

describe("wa_member_add", () => {
    it("valide numéro et nom, retire le ~, refuse les membres simples", async () => {
        const db = await setup();
        const v = await validateAction("wa_member_add", { phone: "+212 660-139913", name: "~Hind Ratib" }, "admin", db);
        expect(v.ok && v.payload).toEqual({ phone: "212660139913", name: "Hind Ratib" });
        expect((await validateAction("wa_member_add", { phone: "12", name: "X" }, "admin", db)).ok).toBe(false);
        expect((await validateAction("wa_member_add", { phone: "0660139913", name: "X" }, "member", db)).ok).toBe(false);
    });
});
