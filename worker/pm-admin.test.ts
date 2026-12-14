import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import { handlePmAdminRequest } from "./pm-admin";

let d: D1Like;
type U = { role: string; isDemo?: boolean; id?: number; email?: string } | null;
const call = (method: string, body?: unknown, user: U = { role: "admin", id: 7 }, path = "/api/pm-admin", raw?: string) =>
    handlePmAdminRequest(
        new Request("https://x.test" + path, { method, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }),
        { DB: d } as any,
        {},
        async () => user,
    );
const post = (body: unknown, user?: U) => call("POST", body, user);
const get = async () => (await call("GET"))!.json() as Promise<any>;

beforeEach(() => { d = fakeWaDb(); });

describe("handlePmAdminRequest", () => {
    it("returns null for foreign paths", async () => {
        expect(await call("GET", undefined, { role: "admin" }, "/api/other")).toBeNull();
    });

    it("403 for anonymous, member and demo", async () => {
        expect((await call("GET", undefined, null))!.status).toBe(403);
        expect((await call("GET", undefined, { role: "member" }))!.status).toBe(403);
        expect((await call("GET", undefined, { role: "admin", isDemo: true }))!.status).toBe(403);
        expect((await call("GET", undefined, { role: "super_admin" }))!.status).toBe(200);
    });

    it("GET returns the four lists", async () => {
        const b = await get();
        expect(Object.keys(b).sort()).toEqual(["events", "notes", "reminders", "tasks"]);
    });

    it("reminder:add converts Casablanca wall time to UTC", async () => {
        const r = await post({ action: "reminder:add", text: "Appeler", due: "2026-12-20T18:00" });
        expect(r!.status).toBe(200);
        const b = await get();
        expect(b.reminders[0].due_at).toBe(Date.UTC(2026, 11, 20, 17, 0));
        const a = await d.prepare("SELECT actor FROM pm_audit").first<{ actor: string }>();
        expect(a!.actor).toBe("admin:7");
    });

    it("reminder:add with invalid date is 400 and stores nothing", async () => {
        expect((await post({ action: "reminder:add", text: "x", due: "demain" }))!.status).toBe(400);
        expect((await post({ action: "reminder:add", text: "x" }))!.status).toBe(400);
        expect((await get()).reminders).toEqual([]);
    });

    it("unexpected errors are logged without body or token and return 500", async () => {
        const spy = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const broken = { prepare: () => { throw new Error("db down"); } } as unknown as D1Like;
            const r = await handlePmAdminRequest(
                new Request("https://x.test/api/pm-admin", { method: "POST", headers: { Authorization: "Bearer SECRET-TOKEN-123" }, body: JSON.stringify({ action: "note:add", text: "SECRET-BODY-456" }) }),
                { DB: broken } as any,
                {},
                async () => ({ role: "admin", id: 7 }),
            );
            expect(r!.status).toBe(500);
            expect(await r!.json()).toEqual({ error: "Erreur serveur" });
            expect(spy).toHaveBeenCalled();
            expect(spy.mock.calls[0][0]).toBe("[pm-admin] failed");
            expect(spy.mock.calls[0][1]).toBe("note:add");
            const logged = spy.mock.calls.flat().map(a => (a instanceof Error ? a.message + (a.stack ?? "") : String(a))).join(" ");
            expect(logged).not.toContain("SECRET-TOKEN-123");
            expect(logged).not.toContain("SECRET-BODY-456");
        } finally { spy.mockRestore(); }
    });

    it("validation errors map to 400 with message", async () => {
        const r = await post({ action: "note:add", text: "  " });
        expect(r!.status).toBe(400);
        expect(((await r!.json()) as any).error).toBe("Texte invalide");
    });

    it("notes, tasks, events full cycle", async () => {
        expect((await post({ action: "note:add", text: "n1" }))!.status).toBe(200);
        expect((await post({ action: "task:add", title: "t1", assignee: "Sara", due: "2026-12-20T09:00" }))!.status).toBe(200);
        expect((await post({ action: "event:add", title: "e1", starts: "2099-01-01T10:00", ends: "2099-01-01T11:00" }))!.status).toBe(200);
        let b = await get();
        expect(b.notes[0].author).toBe("admin:7");
        expect(b.tasks[0].due_at).toBe(Date.UTC(2026, 11, 20, 8, 0));
        expect(b.events).toHaveLength(1);
        expect((await post({ action: "task:status", id: b.tasks[0].id, status: "done" }))!.status).toBe(200);
        expect((await post({ action: "note:delete", id: b.notes[0].id }))!.status).toBe(200);
        expect((await post({ action: "task:delete", id: b.tasks[0].id }))!.status).toBe(200);
        expect((await post({ action: "event:delete", id: b.events[0].id }))!.status).toBe(200);
        b = await get();
        expect([b.notes, b.tasks, b.events]).toEqual([[], [], []]);
    });

    it("reminder:cancel works; bad id is 400", async () => {
        await post({ action: "reminder:add", text: "x", due: "2026-12-20T18:00" });
        const id = (await get()).reminders[0].id;
        expect((await post({ action: "reminder:cancel", id: "a" }))!.status).toBe(400);
        expect((await post({ action: "reminder:cancel", id }))!.status).toBe(200);
        expect((await get()).reminders[0].status).toBe("cancelled");
    });

    it("actor falls back to email", async () => {
        await post({ action: "note:add", text: "n" }, { role: "admin", email: "a@b.c" });
        expect((await get()).notes[0].author).toBe("admin:a@b.c");
    });

    it("400 on bad JSON, non-object, unknown action; 405 on other methods", async () => {
        expect((await call("POST", undefined, { role: "admin" }, "/api/pm-admin", "{nope"))!.status).toBe(400);
        expect((await post([1]))!.status).toBe(400);
        expect((await post({ action: "boom" }))!.status).toBe(400);
        expect((await call("DELETE"))!.status).toBe(405);
    });

    it("503 without D1", async () => {
        const r = await handlePmAdminRequest(new Request("https://x.test/api/pm-admin"), {} as any, {}, async () => ({ role: "admin" }));
        expect(r!.status).toBe(503);
    });
});
