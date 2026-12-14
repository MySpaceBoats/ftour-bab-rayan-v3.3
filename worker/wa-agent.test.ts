import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import * as s from "./wa-store";
import { handleInbound, handleWaAgentRequest, type WaEnv } from "./wa-agent";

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
});

describe("handleInbound", () => {
    it("replies to an authorised member, once per id", async () => {
        expect(await handleInbound(d, msg(), NOW)).toBe("replied");
        expect(await queued()).toEqual(["Présent."]);
        expect(await handleInbound(d, msg(), NOW)).toBe("duplicate");
        expect(await queued()).toEqual(["Présent."]);
    });

    it("ignores other groups and untagged messages", async () => {
        expect(await handleInbound(d, msg({ id: "m2", group: "other@g.us" }), NOW)).toBe("ignored");
        expect(await handleInbound(d, msg({ id: "m3", text: "bonjour" }), NOW)).toBe("ignored");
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
        expect(answer).toHaveBeenCalledWith({ actor: { phone: "212612345678", name: "Reda", level: "admin" }, text: "#mrjar salut", context: [] });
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

    it("bounds /inbox context to 10 strings of 500 chars", async () => {
        const answer = vi.fn(async () => "ok");
        const ctx: unknown[] = Array.from({ length: 100 }, (_, i) => (i % 5 === 0 ? i : `m${i}-` + "y".repeat(i === 99 ? 900 : 10)));
        await handleWaAgentRequest(req("/inbox", "POST", { id: "c1", group: G, from: OK, text: "#mrjar hi", context: ctx }), env(), {}, undefined, answer);
        const got = (answer.mock.calls[0] as any)[0].context as string[];
        const expected = ctx.filter((x): x is string => typeof x === "string").slice(-10).map(x => x.slice(0, 500));
        expect(got).toEqual(expected);
        expect(got.length).toBe(10);
        expect(got.some(x => x.length === 500)).toBe(true);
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

    it("session is sealed at rest", async () => {
        expect((await handleWaAgentRequest(req("/session", "PUT", { session: "creds" }), env(), {}))!.status).toBe(200);
        const r = (await handleWaAgentRequest(req("/session", "GET"), env(), {}))!;
        expect(await r.json()).toEqual({ session: "creds" });
        const stored = await s.getSession(d);
        expect(stored).not.toBeNull();
        expect(stored).not.toBe("creds");
        expect((await handleWaAgentRequest(req("/session", "GET"), { ...env(), WA_SESSION_KEY: undefined }, {}))!.status).toBe(503);
    });

    it("POST /sent forbidden pauses the line", async () => {
        const id = await s.enqueue(d, G, "x", Date.now());
        const r = (await handleWaAgentRequest(req("/sent", "POST", { id, ok: false, error: "403", forbidden: true }), env(), {}))!;
        expect(r.status).toBe(200);
        expect((await s.getState(d)).paused_until).toBeGreaterThan(Date.now());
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
