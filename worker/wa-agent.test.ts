import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import * as store from "./wa-store";
import * as s from "./wa-store";
import { proposeAction } from "./jarvis-actions";
import { answerCommand } from "./jarvis";
import { handleInbound, handleWaAgentRequest, neutralizeTag, type WaEnv } from "./wa-agent";
import { hasTag } from "./wa-core";
import { requestResync } from "./wa-contacts";
import { disableChat, disabledChats } from "./wa-history";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const G = "120363@g.us";
const OK = "212612345678@s.whatsapp.net";
let d: D1Like;
const queued = async () => (await d.prepare("SELECT text FROM wa_outbox ORDER BY id").all<{ text: string }>()).results.map(r => r.text);
const msg = (over: Partial<{ id: string; group: string; from: string; text: string }> = {}) =>
    ({ id: "m1", group: G, from: OK, text: "#mrjar salut", ...over });

beforeEach(async () => {
    d = fakeWaDb();
    await s.setGroup(d, G, "Equipe");
    await s.addMember(d, { phone: "212612345678", name: "Reda", level: "admin" });
    await s.saveState(d, { status: "connected", phone: "212612345678" });
});

describe("handleInbound", () => {
    it("replies to an authorised member, once per id", async () => {
        expect(await handleInbound(d, msg(), NOW)).toBe("replied");
        expect(await queued()).toEqual(["Présent."]);
        expect(await handleInbound(d, msg(), NOW)).toBe("duplicate");
        expect(await queued()).toEqual(["Présent."]);
    });

    it("ignores untagged messages", async () => {
        expect(await handleInbound(d, msg({ id: "m3", text: "bonjour" }), NOW)).toBe("ignored");
        expect(await handleInbound(d, msg({ id: "m3b", group: "212633333333@s.whatsapp.net", text: "bonjour" }), NOW)).toBe("ignored");
        const r = await d.prepare("SELECT COUNT(*) AS n FROM wa_inbox").first<{ n: number }>();
        expect(r?.n).toBe(0);
    });

    it("refuses unknown senders and lid jids, throttled", async () => {
        expect(await handleInbound(d, msg({ id: "m4", from: "212699999999@s.whatsapp.net" }), NOW)).toBe("refused");
        expect(await handleInbound(d, msg({ id: "m5", from: "99999@lid" }), NOW + 1000)).toBe("refused");
        expect(await queued()).toEqual(["Désolé, ce numéro n'est pas autorisé à me donner des ordres."]);
    });
});

describe("handleInbound processing", () => {
    it("defers the answer to waitUntil and enqueues it", async () => {
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        const answer = vi.fn(async () => { await gate; return "Réponse simulée"; });
        let p: Promise<unknown> | undefined;
        expect(await handleInbound(d, msg(), NOW, answer, q => { p = q; })).toBe("replied");
        expect(p).toBeInstanceOf(Promise);
        expect(await queued()).toEqual([]);
        release();
        await p;
        expect(await queued()).toEqual(["Réponse simulée"]);
        expect(answer).toHaveBeenCalledWith({ actor: { phone: "212612345678", name: "Reda", level: "admin" }, text: "#mrjar salut", context: [], chat: G });
    });

    it("does not call answer for unknown numbers", async () => {
        const answer = vi.fn(async () => "x");
        expect(await handleInbound(d, msg({ from: "212699999999@s.whatsapp.net" }), NOW, answer)).toBe("refused");
        expect(answer).not.toHaveBeenCalled();
    });

    it("enqueues a failure message when answer throws", async () => {
        let p: Promise<unknown> | undefined;
        await handleInbound(d, msg(), NOW, async () => { throw new Error("boom"); }, q => { p = q; });
        await expect(p).resolves.toBeUndefined();
        expect(await queued()).toEqual(["Je n'ai pas pu traiter cette demande."]);
    });
});

describe("handleWaAgentRequest", () => {
    const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const env = (): WaEnv => ({ DB: d, WA_AGENT_SECRET: "sek", WA_SESSION_KEY: KEY });
    const req = (path: string, method = "POST", body?: unknown, secret = "sek") =>
        new Request("https://x.test/api/wa-agent" + path, {
            method,
            headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });

    it("POST /contacts: 401, 400, stores valid rows", async () => {
        expect((await handleWaAgentRequest(req("/contacts", "POST", { contacts: [] }, "nope"), env(), {}))!.status).toBe(401);
        expect((await handleWaAgentRequest(req("/contacts", "POST", {}), env(), {}))!.status).toBe(400);
        const r = await handleWaAgentRequest(req("/contacts", "POST", { contacts: [{ jid: "a@s.whatsapp.net", name: "A" }, { name: "bad" }] }), env(), {});
        expect(await r!.json()).toEqual({ stored: 1 });
    });

    it("returns null for foreign paths", async () => {
        expect(await handleWaAgentRequest(new Request("https://x.test/api/other"), env(), {})).toBeNull();
    });

    it("503 without secret, 401 with a wrong one", async () => {
        expect((await handleWaAgentRequest(req("/claim"), { DB: d }, {}))!.status).toBe(503);
        expect((await handleWaAgentRequest(req("/claim", "POST", {}, "nope"), env(), {}))!.status).toBe(401);
    });

    it("POST /inbox replies", async () => {
        const r = (await handleWaAgentRequest(req("/inbox", "POST", { id: "z1", group: G, from: OK, text: "#mrjar hi" }), env(), {}))!;
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ result: "replied" });
    });

    it("bounds /inbox context to 30 strings of 1500 chars", async () => {
        const answer = vi.fn(async () => "ok");
        const ctx: unknown[] = Array.from({ length: 100 }, (_, i) => (i % 5 === 0 ? i : `m${i}-` + "y".repeat(i === 99 ? 2000 : 10)));
        await handleWaAgentRequest(req("/inbox", "POST", { id: "c1", group: G, from: OK, text: "#mrjar hi", context: ctx }), env(), {}, undefined, answer);
        const got = (answer.mock.calls[0] as any)[0].context as string[];
        const expected = ctx.filter((x): x is string => typeof x === "string").slice(-30).map(x => x.slice(0, 1500));
        expect(got).toEqual(expected);
        expect(got.length).toBe(30);
        expect(got.some(x => x.length === 1500)).toBe(true);
    });

    it("ignores a non-array context without error", async () => {
        const answer = vi.fn(async () => "ok");
        const r = (await handleWaAgentRequest(req("/inbox", "POST", { id: "c2", group: G, from: OK, text: "#mrjar hi", context: "x" }), env(), {}, undefined, answer))!;
        expect(r.status).toBe(200);
        expect((answer.mock.calls[0] as any)[0].context).toEqual([]);
    });

    it("POST /claim returns typing time", async () => {
        await s.enqueue(d, G, "Présent.", Date.now());
        const r = (await handleWaAgentRequest(req("/claim"), env(), {}))!;
        const j = (await r.json()) as { messages: { text: string; typingMs: number }[] };
        expect(j.messages).toHaveLength(1);
        expect(j.messages[0].typingMs).toBeGreaterThan(0);
    });

    it("POST /claim signals a requested contacts resync exactly once", async () => {
        const claim = async () => ((await (await handleWaAgentRequest(req("/claim"), env(), {}))!.json()) as { resync: boolean }).resync;
        expect(await claim()).toBe(false);
        await requestResync(d, Date.now());
        await requestResync(d, Date.now());
        expect(await claim()).toBe(true);
        expect(await claim()).toBe(false);
    });

    it("session is sealed at rest", async () => {
        expect((await handleWaAgentRequest(req("/session", "PUT", { session: "creds" }), env(), {}))!.status).toBe(200);
        const r = (await handleWaAgentRequest(req("/session", "GET"), env(), {}))!;
        expect(await r.json()).toEqual({ session: "creds" });
        const stored = await s.getSession(d);
        expect(stored).not.toBeNull();
        expect(stored).not.toBe("creds");
        expect((await handleWaAgentRequest(req("/session", "GET"), { ...env(), WA_SESSION_KEY: undefined }, {}))!.status).toBe(503);
    });

    it("POST /sent forbidden no longer pauses the line", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const id = await s.enqueue(d, G, "secret text", Date.now());
        await s.enqueue(d, G, "y", Date.now());
        const r = (await handleWaAgentRequest(req("/sent", "POST", { id, ok: false, error: "403", forbidden: true }), env(), {}))!;
        expect(r.status).toBe(200);
        expect((await s.getState(d)).paused_until).toBe(0);
        expect(warn).toHaveBeenCalledWith("jarvis: WhatsApp a refusé un envoi (403)");
        expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
        warn.mockRestore();
        const c = (await (await handleWaAgentRequest(req("/claim"), env(), {}))!.json()) as { messages: unknown[] };
        expect(c.messages.length).toBeGreaterThan(0);
    });

    async function seed200() {
        for (let i = 0; i < 200; i++) {
            const id = await s.enqueue(d, G, `s${i}`, Date.now());
            await s.claimOutbox(d, Date.now(), 1);
            await s.markSent(d, id, true, Date.now());
        }
        await s.enqueue(d, G, "next", Date.now());
    }

    it("POST /claim has no cap without WA_DAILY_MAX", async () => {
        await seed200();
        const j = (await (await handleWaAgentRequest(req("/claim"), env(), {}))!.json()) as { messages: unknown[] };
        expect(j.messages).toHaveLength(1);
    });

    it("POST /claim honours WA_DAILY_MAX as a kill switch", async () => {
        await seed200();
        const j = (await (await handleWaAgentRequest(req("/claim"), { ...env(), WA_DAILY_MAX: "5" }, {}))!.json()) as { messages: unknown[] };
        expect(j.messages).toEqual([]);
    });

    it("non-object JSON bodies give 400", async () => {
        for (const b of [null, [1], "str", 5]) {
            expect((await handleWaAgentRequest(req("/inbox", "POST", b), env(), {}))!.status).toBe(400);
        }
    });

    it("500 hides exception text", async () => {
        const bad = { prepare() { throw new Error("secret-detail"); }, batch: async () => [] } as unknown as D1Like;
        const r = (await handleWaAgentRequest(req("/claim"), { ...env(), DB: bad }, {}))!;
        expect(r.status).toBe(500);
        const t = await r.text();
        expect(t).not.toContain("secret-detail");
        expect(JSON.parse(t)).toEqual({ error: "erreur interne" });
    });
});

describe("/state groups normalisation", () => {
    it("keeps only valid groups, mapping id to jid", async () => {
        const res = await handleWaAgentRequest(
            new Request("https://x.test/api/wa-agent/state", {
                method: "POST",
                headers: { Authorization: "Bearer sek", "Content-Type": "application/json" },
                body: JSON.stringify({ status: "connected", groups: [{ id: "1@g.us", name: "A" }, { jid: "2@g.us", name: "B" }, { name: "x" }, 5] }),
            }),
            { DB: d, WA_AGENT_SECRET: "sek" }, {});
        expect(res!.status).toBe(200);
        expect((await s.getState(d)).groups).toEqual([{ jid: "1@g.us", name: "A" }, { jid: "2@g.us", name: "B" }]);
    });
});

describe("confirmation oui/non", () => {
    const SARA = { phone: "212611111111", level: "admin" as const };
    const OMAR = { phone: "212622222222", level: "member" as const };
    const jid = (p: string) => p + "@s.whatsapp.net";
    let n = 0;
    const say = (from: string, text: string, now = NOW + 1000, env?: any, answer?: any) =>
        handleInbound(d, { id: "c" + ++n, group: G, from: jid(from), text }, now, answer, undefined, env);
    const cap = async (id: number) => ((await d.prepare("SELECT capacity FROM t_ramadan_days WHERE id=?").bind(id).first()) as any).capacity;
    const status = async (id: number) => ((await d.prepare("SELECT status, result FROM jarvis_actions WHERE id=?").bind(id).first()) as any);
    const propose = (author: { phone: string; level: "member" | "admin" }, now = NOW) =>
        proposeAction(d, { kind: "day_set_capacity", payload: { day_number: 12, capacity: 250 }, summary: "Fixer la capacité du jour 12 à 250", author }, now);
    const READONLY = "Lecture seule : cette action est réservée aux admins.";
    const noModel = () => vi.fn(async () => "MODEL");

    beforeEach(async () => {
        await d.prepare("CREATE TABLE t_ramadan_days (id INTEGER PRIMARY KEY, day_number INTEGER, date TEXT, capacity INTEGER, registered_count INTEGER, is_open INTEGER, updated_at TEXT)").run();
        await d.prepare("INSERT INTO t_ramadan_days VALUES (7,12,'2027-02-28',100,0,1,NULL)").run();
        await s.addMember(d, { phone: SARA.phone, name: "Sara", level: "admin" });
        await s.addMember(d, { phone: OMAR.phone, name: "Omar", level: "member" });
        await s.saveState(d, { status: "connected", phone: SARA.phone }); // Sara = propriétaire de la ligne
    });

    it("wa_send : confirmation « oui N » met texte + signature en file vers le jid du contact", async () => {
        const to = "212633333333@s.whatsapp.net";
        await d.prepare("INSERT INTO wa_contacts(jid, name, phone, kind, updated_at) VALUES (?, 'Amina', '212633333333', 'contact', 1)").bind(to).run();
        const id = await proposeAction(d, { kind: "wa_send", payload: { to, text: "Salut" }, summary: "Envoyer à Amina", author: SARA }, NOW);
        await say(SARA.phone, `#mrjar oui ${id}`, NOW + 1000, { DB: d }, noModel());
        const rows = (await d.prepare("SELECT group_jid, text FROM wa_outbox WHERE group_jid=?").bind(to).all<{ group_jid: string; text: string }>()).results;
        expect(rows).toEqual([{ group_jid: to, text: "Salut\n— Mr. Jar, l'assistant personnel de Reda" }]);
        expect(await status(id)).toMatchObject({ status: "done", result: "Message mis en file pour Amina" });
    });

    it("l'auteur confirme: exécuté une fois, Fait une seule fois, puis Aucune action en attente", async () => {
        const id = await propose(SARA);
        const answer = noModel(), fetchSpy = vi.fn();
        vi.stubGlobal("fetch", fetchSpy);
        try {
            expect(await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d }, answer)).toBe("replied");
            expect(await cap(7)).toBe(250);
            expect(await queued()).toEqual(["Fait : capacité fixée à 250"]);
            expect(await status(id)).toMatchObject({ status: "done", result: "capacité fixée à 250" });
            await say(SARA.phone, "#mrjar oui", NOW + 2000, { DB: d }, answer);
            expect(await queued()).toEqual(["Fait : capacité fixée à 250", "Aucune action en attente."]);
            expect(answer).not.toHaveBeenCalled();
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally { vi.unstubAllGlobals(); }
    });

    it("sans id avec un seul pending: l'exécute", async () => {
        const a = await propose(SARA);
        await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d });
        expect((await status(a)).status).toBe("done");
    });

    it("sans id avec plusieurs pending: rien exécuté, demande l'id avec la liste", async () => {
        const a = await propose(SARA), b = await propose(SARA);
        await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d });
        const q = await queued();
        expect(q).toHaveLength(1);
        expect(q[0]).toContain("Plusieurs actions en attente : précisez l'id (ex. « #mrjar oui ");
        expect(q[0]).toContain(`#${a} : Fixer la capacité du jour 12 à 250`);
        expect(q[0]).toContain(`#${b} : `);
        expect((await status(a)).status).toBe("pending");
        expect((await status(b)).status).toBe("pending");
        expect(await cap(7)).toBe(100);
        await say(SARA.phone, "#mrjar non", NOW + 2000, { DB: d });
        expect((await queued())[1]).toContain("Plusieurs actions en attente");
        expect((await status(a)).status).toBe("pending");
        expect((await status(b)).status).toBe("pending");
    });

    it("oui <id> exécute la bonne action parmi plusieurs", async () => {
        const a = await propose(SARA), b = await propose(SARA);
        await say(SARA.phone, `#mrjar oui ${a}`, NOW + 1000, { DB: d });
        expect((await status(a)).status).toBe("done");
        expect((await status(b)).status).toBe("pending");
        await say(SARA.phone, `#mrjar non ${b}`, NOW + 2000, { DB: d });
        expect((await status(b)).status).toBe("cancelled");
    });

    it("admin rétrogradé: ne peut pas confirmer son site_pr, reste pending", async () => {
        await d.prepare("UPDATE wa_member SET level='member' WHERE phone=?").bind(SARA.phone).run();
        const id = await proposeAction(d, { kind: "site_pr", payload: { title: "t", files: [{ path: "a.md", content: "x" }] }, summary: "Ouvrir une PR", author: { phone: SARA.phone, level: "admin" } }, NOW);
        const f = vi.fn(); vi.stubGlobal("fetch", f);
        try {
            await say(SARA.phone, `#mrjar oui ${id}`, NOW + 1000, { DB: d, GITHUB_TOKEN: "tok", GITHUB_REPO: "o/r" });
            expect(await queued()).toEqual([READONLY]);
            expect((await status(id)).status).toBe("pending");
            expect(f).not.toHaveBeenCalled();
        } finally { vi.unstubAllGlobals(); }
    });

    it("finishAction qui jette dans fail: message Échec, pas le générique", async () => {
        const id = await propose(SARA);
        await d.prepare("DROP TABLE t_ramadan_days").run();
        const orig = d.prepare.bind(d);
        const err = vi.spyOn(console, "error").mockImplementation(() => {});
        (d as any).prepare = (sql: string) => { if (/^UPDATE jarvis_actions SET status=\?, result=\?/.test(sql)) throw new Error("d1 down"); return orig(sql); };
        await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d });
        (d as any).prepare = orig;
        const q = await queued();
        expect(q).toHaveLength(1);
        expect(q[0]).toMatch(/^Échec : /);
        expect(q[0]).not.toContain("pas pu traiter");
        expect(err).toHaveBeenCalled();
        err.mockRestore();
        void id;
    });

    it("un membre non auteur est refusé avec un id, l'action reste pending", async () => {
        const id = await propose(SARA);
        await say(OMAR.phone, `#mrjar oui ${id}`, NOW + 1000, { DB: d });
        expect(await queued()).toEqual([READONLY]);
        expect((await status(id)).status).toBe("pending");
        expect(await cap(7)).toBe(100);
    });

    it("un membre, même auteur d'une ancienne proposition, est en lecture seule: ni claim ni cancel", async () => {
        const id = await propose({ phone: OMAR.phone, level: "member" });
        await say(OMAR.phone, "#mrjar oui", NOW + 1000, { DB: d });
        await say(OMAR.phone, `#mrjar oui ${id}`, NOW + 2000, { DB: d });
        await say(OMAR.phone, "#mrjar non", NOW + 3000, { DB: d });
        await say(OMAR.phone, `#mrjar non ${id}`, NOW + 4000, { DB: d });
        expect(await queued()).toEqual([READONLY]); // dédupliqué par chat sur 60 s
        expect((await status(id)).status).toBe("pending");
        expect(await cap(7)).toBe(100);
    });

    it("un admin exécute l'action d'un autre", async () => {
        await s.saveState(d, { status: "connected", phone: "212612345678" }); // Reda = propriétaire, auteur = Sara
        const id = await propose(SARA);
        await say("212612345678", `#mrjar OUI ${id}`, NOW + 1000, { DB: d });
        expect(await queued()).toEqual(["Fait : capacité fixée à 250"]);
        expect(await cap(7)).toBe(250);
    });

    it("oui tardif: message d'expiration, rien exécuté", async () => {
        const id = await propose(SARA);
        await say(SARA.phone, `#mrjar oui ${id}`, NOW + 11 * 60_000, { DB: d });
        expect(await queued()).toEqual(["Cette action a expiré, redemande-la."]);
        expect(await cap(7)).toBe(100);
        expect((await status(id)).status).toBe("expired");
    });

    it("oui sans id tardif: aucune action en attente", async () => {
        await propose(SARA);
        await say(SARA.phone, "#mrjar oui", NOW + 11 * 60_000, { DB: d });
        expect(await queued()).toEqual(["Aucune action en attente."]);
    });

    it("id inconnu: Aucune action en attente", async () => {
        await say(SARA.phone, "#mrjar oui 999", NOW + 1000, { DB: d });
        expect(await queued()).toEqual(["Aucune action en attente."]);
    });

    it("non annule; répété: Rien à annuler; non-auteur ne peut pas annuler", async () => {
        const id = await propose(SARA);
        await say(OMAR.phone, `#mrjar non ${id}`, NOW + 1000);
        expect((await status(id)).status).toBe("pending");
        await say(SARA.phone, "#mrjar non", NOW + 2000);
        expect((await status(id)).status).toBe("cancelled");
        await say(SARA.phone, "#mrjar annule", NOW + 3000);
        const q = await queued();
        expect(q.slice(-2)).toEqual(["Annulé.", "Rien à annuler."]);
        expect(q[0]).toBe(READONLY);
        expect(await cap(7)).toBe(100);
    });

    it("aucun appel au modèle (fetch) pendant oui/non; texte libre passe par le modèle", async () => {
        await propose(SARA);
        const fetchSpy = vi.fn(async () => new Response("{}", { status: 500 }));
        vi.stubGlobal("fetch", fetchSpy);
        try {
            const menv = { DB: d, OPENROUTER_API_KEY: "k", JARVIS_MODEL: "x/y" };
            const real = (a: any) => answerCommand(menv, d, a, NOW + 1000);
            await say(SARA.phone, "#mrjar oui", NOW + 1000, menv, real);
            await say(SARA.phone, "#mrjar non", NOW + 2000, menv, real);
            expect(fetchSpy).not.toHaveBeenCalled();
            await say(SARA.phone, "#mrjar quoi de neuf", NOW + 2500, menv, real);
            expect(fetchSpy).toHaveBeenCalled();
        } finally { vi.unstubAllGlobals(); }
        const answer = noModel();
        await say(SARA.phone, "#mrjar oui mais attends", NOW + 3000, { DB: d }, answer);
        expect(answer).toHaveBeenCalledTimes(1);
    });

    it("exécuteur en échec (GitHub 500): Échec, status failed, jamais done", async () => {
        const id = await proposeAction(d, { kind: "site_pr", payload: { title: "T", files: [{ path: "a.md", content: "x" }] }, summary: "Ouvrir une PR", author: SARA }, NOW);
        const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ message: "boom" }), { status: 500 }));
        vi.stubGlobal("fetch", fetchSpy);
        try { await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d, GITHUB_TOKEN: "tok", GITHUB_REPO: "o/r" }); }
        finally { vi.unstubAllGlobals(); }
        const q = await queued();
        expect(q).toHaveLength(1);
        expect(q[0]).toMatch(/^Échec : /);
        expect(q[0]).not.toContain("Fait");
        const st = await status(id);
        expect(st.status).toBe("failed");
        expect(st.result).toMatch(/GitHub 500/);
    });

    it("finishAction qui jette après run réussi: Fait quand même, action exécutée", async () => {
        const id = await propose(SARA);
        const orig = d.prepare.bind(d);
        const err = vi.spyOn(console, "error").mockImplementation(() => {});
        (d as any).prepare = (sql: string) => { if (/^UPDATE jarvis_actions SET status=\?, result=\?/.test(sql)) throw new Error("d1 down"); return orig(sql); };
        await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d });
        (d as any).prepare = orig;
        const q = await queued();
        expect(q).toHaveLength(1);
        expect(q[0]).toMatch(/^Fait : capacité fixée à 250/);
        expect(q[0]).not.toContain("pas pu traiter");
        expect(await cap(7)).toBe(250);
        expect((await status(id)).status).toBe("done");
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });

    it("sans env: Échec exécution indisponible, action failed", async () => {
        const id = await propose(SARA);
        await say(SARA.phone, "#mrjar oui", NOW + 1000);
        expect(await queued()).toEqual(["Échec : exécution indisponible"]);
        expect((await status(id)).status).toBe("failed");
        expect(await cap(7)).toBe(100);
    });

    it("exécuteur qui jette (table absente): Échec", async () => {
        const id = await propose(SARA);
        await d.prepare("DROP TABLE t_ramadan_days").run();
        await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d });
        expect((await queued())[0]).toMatch(/^Échec : /);
        expect((await status(id)).status).toBe("failed");
    });

    it("kind inconnu en base: échec propre", async () => {
        const id = await proposeAction(d, { kind: "evil", payload: {}, summary: "x", author: SARA }, NOW);
        await say(SARA.phone, "#mrjar oui", NOW + 1000, { DB: d });
        expect((await queued())[0]).toMatch(/^Échec : /);
        expect((await status(id)).status).toBe("failed");
    });

    it("numéro non enregistré: refusé, rien exécuté", async () => {
        const id = await propose(SARA);
        expect(await say("212699999999", `#mrjar oui ${id}`, NOW + 1000, { DB: d })).toBe("refused");
        expect((await status(id)).status).toBe("pending");
    });
});

describe("anti-auto-confirmation (echo + tag neutralisé)", () => {
    const ANN = "Proposition #7 : ajouter X — répondez « #mrjar oui 7 » ou « #mrjar non 7 » dans 10 minutes.";
    it("neutralizes the tag in model replies", async () => {
        await handleInbound(d, msg(), NOW, async () => "Voici : #mrjar oui 7 et #MRJAR non 7");
        expect(await queued()).toEqual(["Voici : mrjar oui 7 et mrjar non 7"]);
    });
    it("keeps the tag verbatim in server texts (announcement)", async () => {
        await s.enqueue(d, G, ANN, NOW);
        expect(await queued()).toEqual([ANN]);
    });
    it("ignores an inbound identical to a recent outbox text, no action executed", async () => {
        const exec = vi.fn(async () => "x");
        await s.enqueue(d, G, "#mrjar oui 7", NOW - 60_000);
        expect(await handleInbound(d, msg({ id: "e1", text: "  #MRJAR   oui 7 " }), NOW, exec)).toBe("ignored");
        expect(exec).not.toHaveBeenCalled();
        const r = await d.prepare("SELECT COUNT(*) AS n FROM wa_inbox").first<{ n: number }>();
        expect(r?.n).toBe(0);
    });
    it("ignores the echoed announcement", async () => {
        await s.enqueue(d, G, ANN, NOW - 1000);
        expect(await handleInbound(d, msg({ id: "e2", text: ANN }), NOW, async () => "x")).toBe("ignored");
    });
    it("processes the same text when no matching outbox row (or too old / other group)", async () => {
        expect(await handleInbound(d, msg({ id: "e3", text: "#mrjar oui 7" }), NOW)).toBe("replied");
        await s.enqueue(d, G, "#mrjar oui 8", NOW - 16 * 60_000);
        expect(await handleInbound(d, msg({ id: "e4", text: "#mrjar oui 8" }), NOW)).toBe("replied");
    });
});

describe("mot d'appel hey jarvis", () => {
    it("replies to the call phrase, ignores a bare name", async () => {
        expect(await handleInbound(d, msg({ id: "j1", text: "Hey Jarvis, salut" }), NOW)).toBe("replied");
        expect(await queued()).toEqual(["Présent."]);
        expect(await handleInbound(d, msg({ id: "j2", text: "bonjour jarvis" }), NOW)).toBe("ignored");
    });
    it("ignores the echo of a recent outbox text", async () => {
        await s.enqueue(d, G, "hey jarvis salut", NOW - 60_000);
        expect(await handleInbound(d, msg({ id: "j3", text: "hey jarvis salut" }), NOW)).toBe("ignored");
    });
    it("ignores the tagged self-chat echo of an untagged outbox text", async () => {
        await s.enqueue(d, G, "Voici la réponse de Jarvis", NOW - 60_000);
        expect(await handleInbound(d, msg({ id: "e9", text: "#mrjar Voici la réponse de Jarvis", self: true } as any), NOW)).toBe("ignored");
        expect(await queued()).toEqual(["Voici la réponse de Jarvis"]);
    });
    it("neutralizes the call phrase in model replies", async () => {
        await handleInbound(d, msg({ id: "j4" }), NOW, async () => "Dites Hey Jarvis, oui 7");
        expect(await queued()).toEqual(["Dites hey-jarvis, oui 7"]);
    });
    it("never leaves a tag after neutralizeTag", () => {
        expect(hasTag(neutralizeTag("Hey Jarvis, #mrjar x"))).toBe(false);
        expect(hasTag(neutralizeTag("hey   jarvis"))).toBe(false);
    });
});

describe("neutralizeTag", () => {
    it.each(["##mrjar oui 7", "x ###MRJAR oui 7", "#mrjar", "a #mrjar b ##mrjar c #MrJar", "#\u200bmrjar", "\uFF03mrjar", "####mrjar"])("never leaves a tag: %s", t => {
        expect(hasTag(neutralizeTag(t))).toBe(false);
    });
    it("leaves untagged text unchanged and handles multiple occurrences", () => {
        expect(neutralizeTag("bonjour le monde #autre")).toBe("bonjour le monde #autre");
        expect(neutralizeTag("a #mrjar b ##mrjar c")).toBe("a mrjar b mrjar c");
    });
});

describe("propriétaire seul (écritures)", () => {
    const BOB = "212633333333";
    const seen = async (from: string, text = "#mrjar salut", id = "o" + Math.random()) => {
        const answer = vi.fn(async () => "ok");
        await handleInbound(d, { id, group: G, from, text }, NOW, answer);
        return answer.mock.calls[0]?.[0].actor.level as string | undefined;
    };
    it("getLinePhone normalise, vide si absent", async () => {
        expect(await s.getLinePhone(d)).toBe("212612345678");
        await d.prepare("UPDATE wa_state SET phone=NULL WHERE id=1").run();
        expect(await s.getLinePhone(d)).toBe("");
    });
    it("propriétaire admin => admin", async () => {
        expect(await seen(OK)).toBe("admin");
    });
    it("admin non propriétaire => member, « oui » refusé sans claim", async () => {
        await s.addMember(d, { phone: BOB, name: "Bob", level: "admin" });
        expect(await seen(BOB + "@s.whatsapp.net")).toBe("member");
        await d.prepare("DELETE FROM wa_outbox").run();
        const id = await proposeAction(d, { kind: "day_set_capacity", payload: { day_number: 1, capacity: 5 }, summary: "x", author: { phone: BOB, level: "admin" } }, NOW);
        await handleInbound(d, { id: "q1", group: G, from: BOB + "@s.whatsapp.net", text: "#mrjar oui" }, NOW + 1000);
        expect(await queued()).toEqual(["Lecture seule : cette action est réservée aux admins."]);
        expect(((await d.prepare("SELECT status FROM jarvis_actions WHERE id=?").bind(id).first()) as any).status).toBe("pending");
    });
    it("ligne sans numéro => tous en lecture seule", async () => {
        await d.prepare("UPDATE wa_state SET phone=NULL WHERE id=1").run();
        expect(await seen(OK)).toBe("member");
    });
    it("numéro propriétaire mais membre non admin => member", async () => {
        await s.addMember(d, { phone: "212612345678", name: "Reda", level: "member" });
        expect(await seen(OK)).toBe("member");
    });
});

describe("toutes les conversations (groupes + DM)", () => {
    const DM = "212633333333@s.whatsapp.net";
    const rows = async (t: string) => ((await d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()) as any).n as number;
    const answerOk = () => vi.fn(async () => "Réponse");
    it("autre groupe, membre: traité, réponse vers ce groupe", async () => {
        expect(await handleInbound(d, msg({ id: "x1", group: "other@g.us" }), NOW, answerOk())).toBe("replied");
        const o = await d.prepare("SELECT group_jid, text FROM wa_outbox").all<any>();
        expect(o.results).toEqual([{ group_jid: "other@g.us", text: "Réponse" }]);
    });
    it("autre groupe, non-membre: silence total", async () => {
        const a = answerOk();
        expect(await handleInbound(d, msg({ id: "x2", group: "other@g.us", from: "212699999999@s.whatsapp.net" }), NOW, a)).toBe("ignored");
        expect(await rows("wa_outbox")).toBe(0); expect(await rows("wa_inbox")).toBe(0); expect(a).not.toHaveBeenCalled();
    });
    it("groupe configuré, non-membre: REFUSAL inchangé", async () => {
        expect(await handleInbound(d, msg({ id: "x3", from: "212699999999@s.whatsapp.net" }), NOW)).toBe("refused");
        expect(await queued()).toEqual(["Désolé, ce numéro n'est pas autorisé à me donner des ordres."]);
    });
    it("DM non-membre: silence total", async () => {
        expect(await handleInbound(d, { id: "x4", group: DM, from: DM, text: "#mrjar go" }, NOW, answerOk())).toBe("ignored");
        expect(await rows("wa_outbox")).toBe(0); expect(await rows("wa_inbox")).toBe(0);
    });
    it("DM membre non propriétaire: lecture seule, réponse vers le DM", async () => {
        await s.addMember(d, { phone: "212633333333", name: "Bob", level: "admin" });
        const a = answerOk();
        expect(await handleInbound(d, { id: "x5", group: DM, from: DM, text: "#mrjar go" }, NOW, a)).toBe("replied");
        expect(a.mock.calls[0][0].actor.level).toBe("member");
        expect(a.mock.calls[0][0].context).toEqual([]);
        expect((await d.prepare("SELECT group_jid FROM wa_outbox").first<any>()).group_jid).toBe(DM);
    });
    it("DM: le propriétaire confirme « #mrjar oui N », exécuté, réponse vers le DM", async () => {
        await d.prepare("CREATE TABLE t_ramadan_days (id INTEGER PRIMARY KEY, day_number INTEGER, date TEXT, capacity INTEGER, registered_count INTEGER, is_open INTEGER, updated_at TEXT)").run();
        await d.prepare("INSERT INTO t_ramadan_days VALUES (7,12,'2027-02-28',100,0,1,NULL)").run();
        const owner = { phone: "212612345678", level: "admin" as const };
        const id = await proposeAction(d, { kind: "day_set_capacity", payload: { day_number: 12, capacity: 250 }, summary: "cap", author: owner }, NOW);
        expect(await handleInbound(d, { id: "x6", group: DM, from: OK, text: `#mrjar oui ${id}` }, NOW + 1000, undefined, undefined, { DB: d })).toBe("replied");
        const o = await d.prepare("SELECT group_jid, text FROM wa_outbox").first<any>();
        expect(o.group_jid).toBe(DM); expect(o.text).toBe("Fait : capacité fixée à 250");
    });
    it("anti-boucle: écho d'un envoi vers un DM ignoré", async () => {
        await s.enqueue(d, DM, "Proposition #3 : x — répondez « #mrjar oui 3 »", NOW);
        expect(await handleInbound(d, { id: "x7", group: DM, from: OK, text: "Proposition #3 : x — répondez « #mrjar oui 3 »" }, NOW + 1000)).toBe("ignored");
    });
});

describe("limite et dédup des oui/non", () => {
    const BOB = "212633333333";
    it("12 « oui » d'un membre non propriétaire: un seul READONLY (puis limite une fois), le reste silencieux", async () => {
        await s.addMember(d, { phone: BOB, name: "Bob", level: "member" });
        for (let i = 0; i < 1002; i++) await handleInbound(d, { id: "r" + i, group: G, from: BOB + "@s.whatsapp.net", text: "#mrjar oui" }, NOW + i * 10);
        const q = await queued();
        expect(q.filter(t => t.startsWith("Lecture seule"))).toHaveLength(1);
        expect(q.filter(t => t.startsWith("Trop de demandes"))).toHaveLength(1);
        expect(q.length).toBe(2);
    });
    it("le propriétaire reste servi sur des confirmations légitimes (< limite)", async () => {
        for (let i = 0; i < 3; i++) await handleInbound(d, { id: "p" + i, group: G, from: OK, text: "#mrjar non" }, NOW + i * 1000);
        expect(await queued()).toEqual(["Rien à annuler.", "Rien à annuler.", "Rien à annuler."]);
    });
});

describe("historique", () => {
    const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const env = (): WaEnv => ({ DB: d, WA_AGENT_SECRET: "sek", WA_SESSION_KEY: KEY });
    const req = (path: string, method = "POST", body?: unknown, secret = "sek") =>
        new Request("https://x.test/api/wa-agent" + path, {
            method,
            headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    const hist = (body: unknown) => handleWaAgentRequest(req("/history", "POST", body), env(), {})!;
    const histCount = async () => (await d.prepare("SELECT COUNT(*) AS n FROM wa_history").first<{ n: number }>())!.n;

    it("owner off then on: opt-out set, then lifted", async () => {
        await handleInbound(d, msg({ id: "h1", text: "#mrjar historique off" }), NOW);
        expect(await queued()).toEqual(["Historique désactivé et effacé pour cette conversation."]);
        expect(await disabledChats(d)).toEqual([G]);
        await handleInbound(d, msg({ id: "h2", text: "#mrjar historique on" }), NOW + 120_000);
        expect((await queued())[1]).toBe("Historique réactivé.");
        expect(await disabledChats(d)).toEqual([]);
    });

    it("history sync: old timestamp kept, re-delivery idempotent, future clamped", async () => {
        const OLD = NOW - 400 * 86_400_000;
        const body = { id: "old1", chat: G, from: OK, text: "ancien", ts: OLD };
        expect(await (await hist(body)).json()).toEqual({ result: "stored" });
        expect(await (await hist(body)).json()).toEqual({ result: "ignored" });
        expect(await histCount()).toBe(1);
        expect((await d.prepare("SELECT ts FROM wa_history WHERE wa_id='old1'").first<{ ts: number }>())!.ts).toBe(OLD);
        const before = Date.now();
        await hist({ ...body, id: "fut", ts: before + 86_400_000 });
        expect((await d.prepare("SELECT ts FROM wa_history WHERE wa_id='fut'").first<{ ts: number }>())!.ts).toBeLessThan(before + 3_600_000);
    });

    it("works with the hey jarvis trigger", async () => {
        await handleInbound(d, msg({ id: "h1", text: "hey jarvis historique off" }), NOW);
        expect(await disabledChats(d)).toEqual([G]);
        expect(await queued()).toEqual(["Historique désactivé et effacé pour cette conversation."]);
    });

    it("non-owner member and non-owner admin get read-only", async () => {
        await s.addMember(d, { phone: "212677777777", name: "Sara", level: "member" });
        await s.addMember(d, { phone: "212688888888", name: "Adm", level: "admin" });
        await handleInbound(d, msg({ id: "h1", from: "212677777777@s.whatsapp.net", text: "#mrjar historique off" }), NOW);
        await handleInbound(d, msg({ id: "h2", from: "212688888888@s.whatsapp.net", text: "#mrjar historique off" }), NOW + 1000);
        expect(await queued()).toEqual(["Lecture seule : l'historique est réservé au propriétaire."]);
        expect(await disabledChats(d)).toEqual([]);
    });

    it("statut, off clears and blocks, on restarts from zero", async () => {
        await handleInbound(d, msg({ id: "h1", text: "#mrjar historique statut" }), NOW);
        expect((await hist({ id: "w1", chat: G, from: OK, text: "bonjour", ts: NOW })).status).toBe(200);
        await handleInbound(d, msg({ id: "h3", text: "#mrjar historique statut" }), NOW + 2000);
        await handleInbound(d, msg({ id: "h4", text: "#mrjar historique off" }), NOW + 3000);
        await handleInbound(d, msg({ id: "h5", text: "#mrjar historique statut" }), NOW + 4000);
        expect(await (await hist({ id: "w2", chat: G, from: OK, text: "bloqué", ts: NOW })).json()).toEqual({ result: "ignored" });
        await handleInbound(d, msg({ id: "h6", text: "#mrjar historique on" }), NOW + 5000);
        const q = await queued();
        expect(q[0]).toMatch(/^Historique : enregistré \(0 message\)\.$/);
        expect(q[1]).toMatch(/^Historique : enregistré \(1 message, depuis le \d{2}\/\d{2}\)\.$/);
        expect(q[2]).toBe("Historique désactivé et effacé pour cette conversation.");
        expect(q[3]).toBe("Historique : désactivé pour cette conversation.");
        expect(q[4]).toBe("Historique réactivé.");
        expect(await histCount()).toBe(0);
        expect(await (await hist({ id: "w3", chat: G, from: OK, text: "neuf", ts: Date.now() })).json()).toEqual({ result: "stored" });
    });

    it("DM @lid: off only affects that jid", async () => {
        await handleInbound(d, msg({ id: "o1", text: "#mrjar historique off" }), NOW);
        expect(await (await hist({ id: "z1", chat: "99999@lid", from: OK, text: "privé", ts: Date.now() })).json()).toEqual({ result: "stored" });
        expect(await disabledChats(d)).toEqual([G]);
        expect(await histCount()).toBe(1);
    });

    it("non-member sender is stored with a ~ prefix", async () => {
        await hist({ id: "n1", chat: G, from: "212699999999@s.whatsapp.net", name: "Reda", text: "a", ts: Date.now() });
        await hist({ id: "n2", chat: G, from: "212699999999@s.whatsapp.net", text: "b", ts: Date.now() });
        await hist({ id: "n3", chat: G, from: "", text: "c", ts: Date.now() });
        const r = (await d.prepare("SELECT sender_name FROM wa_history ORDER BY wa_id").all<{ sender_name: string }>()).results;
        expect(r.map(x => x.sender_name)).toEqual(["~Reda", "~212699999999", "~inconnu"]);
    });

    it("command text is never stored", async () => {
        await handleInbound(d, msg({ id: "h1", text: "#mrjar historique statut" }), NOW);
        expect(await histCount()).toBe(0);
        expect(await (await hist({ id: "w1", chat: G, from: OK, text: "#mrjar historique off" })).json()).toEqual({ result: "ignored" });
        expect(await (await hist({ id: "w2", chat: G, from: OK, text: "hey jarvis historique statut" })).json()).toEqual({ result: "ignored" });
        expect(await histCount()).toBe(0);
    });

    it("echo of the command is ignored; neutralized reply cannot disable", async () => {
        await d.prepare("INSERT INTO wa_outbox(group_jid, text, created_at) VALUES (?, ?, ?)").bind(G, "#mrjar historique off", NOW).run();
        expect(await handleInbound(d, msg({ id: "e1", text: "#mrjar historique off" }), NOW + 1000)).toBe("ignored");
        expect(await disabledChats(d)).toEqual([]);
        await handleInbound(d, msg({ id: "e2", text: "#mrjar dis-le" }), NOW + 2000, async () => "#mrjar historique off");
        expect(await queued()).toContain("mrjar historique off");
        expect(await disabledChats(d)).toEqual([]);
    });

    it("routes: auth, list, store/ignore, member name, validation", async () => {
        expect((await handleWaAgentRequest(req("/history-chats", "GET", undefined, "nope"), env(), {}))!.status).toBe(401);
        expect(await (await handleWaAgentRequest(req("/history-chats", "GET"), env(), {}))!.json()).toEqual({ disabled: [] });
        await disableChat(d, G, NOW);
        expect(await (await hist({ id: "w0", chat: G, from: OK, text: "salut" })).json()).toEqual({ result: "ignored" });
        expect(await (await handleWaAgentRequest(req("/history-chats", "GET"), env(), {}))!.json()).toEqual({ disabled: [G] });
        await d.prepare("DELETE FROM wa_chat_history").run();
        expect(await (await hist({ id: "w1", chat: G, from: OK, name: "Pseudo", text: "salut", ts: Date.now() })).json()).toEqual({ result: "stored" });
        expect(await (await hist({ id: "w2", chat: G, from: "212699999999@s.whatsapp.net", name: "Inconnu", text: "yo", ts: Date.now() })).json()).toEqual({ result: "stored" });
        expect(await (await hist({ id: "w3", chat: G, from: OK, text: "#mrjar salut", ts: Date.now() })).json()).toEqual({ result: "stored" });
        const names = (await d.prepare("SELECT wa_id, sender_name FROM wa_history ORDER BY wa_id").all<{ wa_id: string; sender_name: string }>()).results;
        expect(names.map(r => r.sender_name)).toEqual(["Reda", "~Inconnu", "Reda"]);
        expect((await hist({ id: "w4", chat: G, from: OK })).status).toBe(400);
        await handleInbound(d, msg({ id: "o1", text: "#mrjar historique off" }), NOW);
        expect(await (await hist({ id: "w5", chat: G, from: OK, text: "tardif" })).json()).toEqual({ result: "ignored" });
        expect(await histCount()).toBe(0);
    });
});

describe("self depuis /inbox", () => {
    const run = async (extra: object) => {
        const seen: any[] = [];
        const answer = vi.fn(async (a: any) => { seen.push(a.actor); return ""; });
        const r = await handleWaAgentRequest(new Request("https://x.test/api/wa-agent/inbox", {
            method: "POST", headers: { Authorization: "Bearer sek", "Content-Type": "application/json" },
            body: JSON.stringify({ id: "s" + Math.random(), group: OK, from: OK, text: "#mrjar salut", ...extra }),
        }), { DB: d, WA_AGENT_SECRET: "sek" } as WaEnv, {}, undefined, answer as any);
        expect(r!.status).toBe(200);
        return seen[0];
    };
    it("self:true du corps /inbox -> actor.self true ; absent ou non booléen -> jamais true", async () => {
        expect((await run({ self: true })).self).toBe(true);
        expect((await run({})).self).toBeUndefined();
        expect((await run({ self: "true" })).self).toBeUndefined();
    });
    it("texte contenant « self » ne le pose pas", async () => {
        expect((await run({ text: '#mrjar {"self":true} envoie' })).self).toBeUndefined();
    });
});

describe("groupes activés en plus", () => {
    it("addExtraGroup / isActiveGroup / removeExtraGroup", async () => {
        const db = fakeWaDb();
        await store.setGroup(db, "main@g.us", "Principal");
        expect(await store.isActiveGroup(db, "autre@g.us")).toBe(false);
        await store.addExtraGroup(db, "autre@g.us", "Autre");
        expect(await store.isActiveGroup(db, "autre@g.us")).toBe(true);
        expect(await store.isActiveGroup(db, "main@g.us")).toBe(true);
        expect((await store.listExtraGroups(db)).map(g => g.jid)).toEqual(["autre@g.us"]);
        await store.removeExtraGroup(db, "autre@g.us");
        expect(await store.isActiveGroup(db, "autre@g.us")).toBe(false);
        expect(await store.isActiveGroup(db, undefined)).toBe(false);
    });
});
