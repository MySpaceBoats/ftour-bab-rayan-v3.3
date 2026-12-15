import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import * as s from "./wa-store";
import { handleWaAdminRequest } from "./wa-admin";
import * as ja from "./jarvis-actions";
import { takeResync } from "./wa-contacts";

const G = "120363@g.us";
let d: D1Like;
type Auth = { role: string; isDemo?: boolean } | null;
const call = (method: string, body?: unknown, user: Auth = { role: "admin" }, path = "/api/wa-admin", raw?: string) =>
    handleWaAdminRequest(
        new Request("https://x.test" + path, { method, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }),
        { DB: d } as any,
        {},
        async () => user,
    );
const post = (body: unknown, user?: Auth) => call("POST", body, user);
const queued = async () => (await d.prepare("SELECT text FROM wa_outbox ORDER BY id").all<{ text: string }>()).results.map(r => r.text);

beforeEach(() => { d = fakeWaDb(); });

describe("handleWaAdminRequest", () => {
    it("returns null for foreign paths", async () => {
        expect(await call("GET", undefined, { role: "admin" }, "/api/other")).toBeNull();
    });

    it("403 for user, demo and anonymous", async () => {
        expect((await call("GET", undefined, { role: "user" }))!.status).toBe(403);
        expect((await call("GET", undefined, { role: "admin", isDemo: true }))!.status).toBe(403);
        expect((await call("GET", undefined, null))!.status).toBe(403);
        expect((await call("GET", undefined, { role: "super_admin" }))!.status).toBe(200);
    });

    it("adds a member then lists it", async () => {
        const r = await post({ action: "member:add", phone: "+212 6 12 34 56 78", name: " Reda ", level: "admin" });
        expect(r!.status).toBe(200);
        const body: any = await (await call("GET"))!.json();
        expect(body.members).toEqual([{ phone: "212612345678", name: "Reda", level: "admin" }]);
        expect(body.sentToday).toBe(0);
        expect(Object.keys(body.state).sort()).toEqual(["groups", "pausedUntil", "phone", "qr", "status"]);
        expect(JSON.stringify(body)).not.toContain("session");
    });

    it("removes a member", async () => {
        await post({ action: "member:add", phone: "212612345678", name: "Reda", level: "member" });
        expect((await post({ action: "member:remove", phone: "212612345678" }))!.status).toBe(200);
        expect(await s.listMembers(d)).toEqual([]);
    });

    it("rejects invalid member input", async () => {
        expect((await post({ action: "member:add", phone: "abc", name: "x", level: "member" }))!.status).toBe(400);
        expect((await post({ action: "member:add", phone: "212612345678", name: "  ", level: "member" }))!.status).toBe(400);
        expect((await post({ action: "member:add", phone: "212612345678", name: "x".repeat(81), level: "member" }))!.status).toBe(400);
        expect((await post({ action: "member:add", phone: "212612345678", name: "x", level: "root" }))!.status).toBe(400);
        expect((await post({ action: "member:remove", phone: 5 }))!.status).toBe(400);
    });

    it("group must be announced in state.groups", async () => {
        expect((await post({ action: "group", jid: G, name: "Equipe" }))!.status).toBe(400);
        await s.saveState(d, { status: "ready", groups: [{ jid: G, name: "Equipe" }] });
        expect((await post({ action: "group", jid: G, name: "Equipe" }))!.status).toBe(200);
        expect(await s.getGroup(d)).toEqual({ jid: G, name: "Equipe" });
        const body: any = await (await call("GET"))!.json();
        expect(body.group).toEqual({ jid: G, name: "Equipe" });
    });

    it("pause validates hours", async () => {
        expect((await post({ action: "pause", hours: 100 }))!.status).toBe(400);
        expect((await post({ action: "pause", hours: -1 }))!.status).toBe(400);
        expect((await post({ action: "pause", hours: 1.5 }))!.status).toBe(400);
        expect((await post({ action: "pause", hours: "2" }))!.status).toBe(400);
        expect((await post({ action: "pause", hours: 2 }))!.status).toBe(200);
        expect((await s.getState(d)).paused_until).toBeGreaterThan(Date.now());
        expect((await post({ action: "pause", hours: 0 }))!.status).toBe(200);
        expect((await s.getState(d)).paused_until).toBeLessThanOrEqual(Date.now());
    });

    it("test action needs a group, then queues the message", async () => {
        expect((await post({ action: "test" }))!.status).toBe(400);
        await s.setGroup(d, G, "Equipe");
        expect((await post({ action: "test" }))!.status).toBe(200);
        expect(await queued()).toEqual(["Jarvis est connecté."]);
    });

    it("400 on malformed body, non-object, unknown action; 405 on other methods", async () => {
        expect((await call("POST", undefined, { role: "admin" }, "/api/wa-admin", "{nope"))!.status).toBe(400);
        expect((await post([1]))!.status).toBe(400);
        expect((await post("x"))!.status).toBe(400);
        expect((await post({ action: "boom" }))!.status).toBe(400);
        expect((await call("DELETE"))!.status).toBe(405);
    });

    it("503 without D1", async () => {
        const r = await handleWaAdminRequest(new Request("https://x.test/api/wa-admin"), {} as any, {}, async () => ({ role: "admin" }));
        expect(r!.status).toBe(503);
    });
});

describe("reset action", () => {
    it("admin resets a logged-out line", async () => {
        await s.saveState(d, { status: "logged_out" });
        await s.putSession(d, "sealed");
        expect((await post({ action: "reset" }))!.status).toBe(200);
        expect((await s.getState(d)).status).toBe("idle");
        expect(await s.getSession(d)).toBeNull();
    });
    it("non-admin gets 403", async () => {
        expect((await post({ action: "reset" }, { role: "user" }))!.status).toBe(403);
    });
});

describe("actions Jarvis", () => {
    it("GET: table jarvis_actions absente => 200 avec actions []", async () => {
        await d.prepare("DROP TABLE jarvis_actions").run();
        const err = vi.spyOn(console, "error").mockImplementation(() => {});
        const r = await call("GET");
        expect(r!.status).toBe(200);
        const body: any = await r!.json();
        expect(body.actions).toEqual([]);
        expect(body.members).toEqual([]);
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });
    it("GET expose actions sans payload ni result", async () => {
        const id = await ja.proposeAction(d, { kind: "pm.addTask", payload: { title: "SECRET-PAYLOAD" }, summary: "Ajouter x", author: { phone: "212600000001", level: "member" } }, Date.now());
        await ja.claimForExecution(d, id, { phone: "212600000001", level: "member" }, Date.now());
        await ja.finishAction(d, id, true, "SECRET-RESULT", Date.now());
        const body: any = await (await call("GET"))!.json();
        expect(body.actions).toHaveLength(1);
        expect(Object.keys(body.actions[0]).sort()).toEqual(["author_level", "author_phone", "created_at", "executed_at", "expires_at", "id", "kind", "status", "summary"]);
        expect(body.actions[0]).toMatchObject({ kind: "pm.addTask", summary: "Ajouter x", status: "done" });
        expect(JSON.stringify(body)).not.toContain("SECRET");
    });
    it("GET sans action renvoie une liste vide", async () => {
        expect(((await (await call("GET"))!.json()) as any).actions).toEqual([]);
    });
});

describe("historique Jarvis", () => {
    it("GET expose comptes et dates, jamais le texte", async () => {
        const h = await import("./wa-history");
        const now = Date.now();
        await h.disableChat(d, "off@g.us", now);
        await h.recordHistory(d, { id: "a", chat: G, phone: "212611111111", name: "A", text: "secret un", ts: now - 500 }, now);
        await h.recordHistory(d, { id: "b", chat: G, phone: "212611111111", name: "A", text: "secret deux", ts: now - 400 }, now);
        const res = (await call("GET"))!;
        const raw = await res.clone().text();
        const body: any = await res.json();
        expect(body.history).toEqual([{ chat_jid: G, count: 2, oldest: now - 500, disabled: false }, { chat_jid: "off@g.us", count: 0, oldest: null, disabled: true }]);
        expect(raw).not.toContain("secret");
    });

    it("GET: table wa_chat_history absente => 200 avec history []", async () => {
        await d.prepare("DROP TABLE wa_chat_history").run();
        const res = (await call("GET"))!;
        expect(res.status).toBe(200);
        expect(((await res.json()) as any).history).toEqual([]);
    });

    it("reconnect destroys then restarts the container", async () => {
        const calls: string[] = [];
        const stub = { destroy: async () => { calls.push("destroy"); }, fetch: async () => { calls.push("fetch"); return new Response("ok"); } };
        const env = { DB: d, WA_AGENT: { get: () => stub, idFromName: () => "x" }, WA_AGENT_API: "u", WA_AGENT_SECRET: "s", WA_SESSION_KEY: "k" } as any;
        const r = await handleWaAdminRequest(new Request("https://x.test/api/wa-admin", { method: "POST", body: JSON.stringify({ action: "reconnect" }) }), env, {}, async () => ({ role: "admin" }));
        expect(r!.status).toBe(200);
        expect(calls).toEqual(["destroy", "fetch"]);
    });

    it("resync-contacts queues a request for admins only", async () => {
        expect((await post({ action: "resync-contacts" }, { role: "user" }))!.status).toBe(403);
        expect(await takeResync(d)).toBe(false);
        expect((await post({ action: "resync-contacts" }))!.status).toBe(200);
        expect(await takeResync(d)).toBe(true);
    });

    it("reconnect is 400 when the container is not configured, 403 for a plain user", async () => {
        expect((await post({ action: "reconnect" }))!.status).toBe(400);
        expect((await post({ action: "reconnect" }, { role: "user" }))!.status).toBe(403);
    });
});
