import { beforeEach, describe, expect, it } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import * as a from "./jarvis-actions";

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const MIN = 60_000;
const author = { phone: "212600000001", level: "member" as const };
const other = { phone: "212600000002", level: "member" as const };
const admin = { phone: "212600000003", level: "admin" as const };
let d: D1Like;
beforeEach(() => { d = fakeWaDb(); });

const propose = (now = NOW) => a.proposeAction(d, { kind: "pm.addTask", payload: { title: "x" }, summary: "Ajouter x", author }, now);
const status = async (id: number) => (await d.prepare("SELECT status FROM jarvis_actions WHERE id=?").bind(id).first<{ status: string }>())!.status;

describe("jarvis-actions", () => {
    it("propose puis claim par l'auteur: ok, TTL 10 min, second claim not_pending", async () => {
        const id = await propose();
        const r = await a.claimForExecution(d, id, author, NOW + 1);
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.row.expires_at - r.row.created_at).toBe(600000);
            expect(JSON.parse(r.row.payload)).toEqual({ title: "x" });
        }
        expect(await a.claimForExecution(d, id, author, NOW + 2)).toEqual({ ok: false, reason: "not_pending" });
    });
    it("deux claims en parallele: un seul ok", async () => {
        const id = await propose();
        const rs = await Promise.all([a.claimForExecution(d, id, author, NOW + 1), a.claimForExecution(d, id, author, NOW + 1)]);
        expect(rs.filter(r => r.ok)).toHaveLength(1);
    });
    it("not_found", async () => {
        expect(await a.claimForExecution(d, 999, author, NOW)).toEqual({ ok: false, reason: "not_found" });
    });
    it("expiree apres 10 min + 1 ms", async () => {
        const id = await propose();
        expect(await a.claimForExecution(d, id, author, NOW + 10 * MIN + 1)).toEqual({ ok: false, reason: "expired" });
        expect(await status(id)).toBe("expired");
    });
    it("membre non auteur: forbidden, reste pending; admin non auteur: ok", async () => {
        const id = await propose();
        expect(await a.claimForExecution(d, id, other, NOW + 1)).toEqual({ ok: false, reason: "forbidden" });
        expect(await status(id)).toBe("pending");
        expect((await a.claimForExecution(d, id, admin, NOW + 2)).ok).toBe(true);
    });
    it("pendingFor: non expirees de ce numero, recentes d'abord", async () => {
        const i1 = await propose(NOW);
        const i2 = await propose(NOW + 1000);
        await a.proposeAction(d, { kind: "k", payload: {}, summary: "s", author: other }, NOW);
        const old = await propose(NOW - 11 * MIN);
        const rows = await a.pendingFor(d, author.phone, NOW + 2000);
        expect(rows.map(r => r.id)).toEqual([i2, i1]);
        expect(rows.map(r => r.id)).not.toContain(old);
    });
    it("expireOld ne touche que les pending echues", async () => {
        const fresh = await propose(NOW);
        const stale = await propose(NOW - 11 * MIN);
        const done = await propose(NOW - 11 * MIN);
        await d.prepare("UPDATE jarvis_actions SET status='done' WHERE id=?").bind(done).run();
        expect(await a.expireOld(d, NOW)).toBe(1);
        expect(await status(fresh)).toBe("pending");
        expect(await status(stale)).toBe("expired");
        expect(await status(done)).toBe("done");
    });
    it("expireOld appele deux fois est idempotent", async () => {
        await propose(NOW - 11 * MIN);
        expect(await a.expireOld(d, NOW)).toBe(1);
        expect(await a.expireOld(d, NOW)).toBe(0);
    });
    it("finishAction false -> failed, true -> done", async () => {
        const id = await propose();
        await a.claimForExecution(d, id, author, NOW + 1);
        await a.finishAction(d, id, false, "boom", NOW + 5);
        const row = (await a.listActions(d))[0];
        expect(row).toMatchObject({ id, status: "failed", result: "boom", executed_at: NOW + 5 });
        const id2 = await propose();
        await a.claimForExecution(d, id2, author, NOW + 1);
        await a.finishAction(d, id2, true, "ok", NOW + 6);
        expect(await status(id2)).toBe("done");
    });
    it("cancelAction: auteur ou admin, pending seulement", async () => {
        const id = await propose();
        expect(await a.cancelAction(d, id, other, NOW + 1)).toBe(false);
        expect(await status(id)).toBe("pending");
        expect(await a.cancelAction(d, id, author, NOW + 1)).toBe(true);
        expect(await status(id)).toBe("cancelled");
        const id2 = await propose();
        expect(await a.cancelAction(d, id2, admin, NOW + 1)).toBe(true);
        expect(await status(id2)).toBe("cancelled");
    });
    it("cancelAction false si inexistante ou deja done, ligne inchangee", async () => {
        expect(await a.cancelAction(d, 999, author, NOW)).toBe(false);
        const id = await propose();
        await a.claimForExecution(d, id, author, NOW + 1);
        expect(await a.cancelAction(d, id, author, NOW + 2)).toBe(false);
        expect(await status(id)).toBe("done");
    });
    it("finishAction ne reecrit pas une ligne cancelled", async () => {
        const id = await propose();
        await a.cancelAction(d, id, author, NOW + 1);
        await a.finishAction(d, id, true, "ok", NOW + 2);
        expect(await status(id)).toBe("cancelled");
    });
    it("listActions recentes d'abord, limite", async () => {
        await propose(); const i2 = await propose(); await propose();
        expect(await a.listActions(d, 2)).toHaveLength(2);
        expect((await a.listActions(d))[0].id).toBeGreaterThan(i2);
    });
});
