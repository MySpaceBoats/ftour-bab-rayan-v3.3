import { beforeEach, describe, expect, it } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import * as s from "./wa-store";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let d: D1Like;
beforeEach(() => { d = fakeWaDb(); });

describe("wa-store", () => {
    it("recordInbox dedupes by waId", async () => {
        const m = { waId: "A1", groupJid: "g@g.us", phone: "212612345678", text: "hi" };
        expect(await s.recordInbox(d, m, NOW)).toBeTypeOf("number");
        expect(await s.recordInbox(d, m, NOW)).toBeNull();
        const r = await d.prepare("SELECT COUNT(*) AS n FROM wa_inbox").first<{ n: number }>();
        expect(r?.n).toBe(1);
    });

    it("members are normalized and validated", async () => {
        await s.addMember(d, { phone: "+212 6 12-34 56 78", name: "Reda", level: "admin" });
        expect(await s.memberByPhone(d, "212612345678")).toMatchObject({ name: "Reda", level: "admin" });
        await expect(s.addMember(d, { phone: "12", name: "x", level: "member" })).rejects.toThrow();
        expect(await s.listMembers(d)).toHaveLength(1);
        await s.removeMember(d, "+212612345678");
        expect(await s.memberByPhone(d, "212612345678")).toBeNull();
    });

    it("state, session and group round-trip", async () => {
        expect((await s.getState(d)).status).toBe("idle");
        await s.saveState(d, { status: "open", qr: null, phone: "212600000000", groups: [{ jid: "g@g.us", name: "G" }] });
        expect(await s.getState(d)).toMatchObject({ status: "open", phone: "212600000000", groups: [{ jid: "g@g.us", name: "G" }] });
        expect(await s.getSession(d)).toBeNull();
        await s.putSession(d, "sealed");
        expect(await s.getSession(d)).toBe("sealed");
        expect(await s.getGroup(d)).toBeNull();
        await s.setGroup(d, "g@g.us", "G");
        await s.setGroup(d, "h@g.us", "H");
        expect(await s.getGroup(d)).toEqual({ jid: "h@g.us", name: "H" });
    });

    it("claimOutbox claims in order, reclaims stale, gives up at 3 tries", async () => {
        for (const t of ["a", "b", "c"]) await s.enqueue(d, "g@g.us", t, NOW);
        const first = await s.claimOutbox(d, NOW);
        expect(first.map(x => x.text)).toEqual(["a", "b", "c"]);
        expect(await s.claimOutbox(d, NOW + MIN)).toEqual([]);
        const id = first[0].id;
        const again = await s.claimOutbox(d, NOW + 6 * MIN);
        expect(again.map(x => x.id)).toContain(id);
        await s.markSent(d, id, false, NOW + 6 * MIN, "boom"); // tries=2 -> queued
        const third = await s.claimOutbox(d, NOW + 7 * MIN);
        expect(third.map(x => x.id)).toContain(id); // tries=3
        await s.markSent(d, id, false, NOW + 7 * MIN, "boom");
        const row = await d.prepare("SELECT status FROM wa_outbox WHERE id=?").bind(id).first<{ status: string }>();
        expect(row?.status).toBe("failed");
    });

    it("markSent ok sets line_start once", async () => {
        const id = await s.enqueue(d, "g@g.us", "x", NOW);
        await s.claimOutbox(d, NOW);
        await s.markSent(d, id, true, NOW);
        expect((await s.getState(d)).line_start).toBe("2026-12-11");
        expect(await s.sentLast24h(d, NOW)).toBe(1);
    });

    it("daily cap and pause block claims", async () => {
        for (let i = 0; i < 15; i++) {
            const id = await s.enqueue(d, "g@g.us", `s${i}`, NOW);
            await s.claimOutbox(d, NOW, 1, 60).then(() => s.markSent(d, id, true, NOW));
        }
        await s.enqueue(d, "g@g.us", "late", NOW);
        expect(await s.claimOutbox(d, NOW + MIN, 5, 60)).toEqual([]);
        const q = await d.prepare("SELECT status FROM wa_outbox WHERE text='late'").first<{ status: string }>();
        expect(q?.status).toBe("queued");
        // past 24h the window frees
        expect((await s.claimOutbox(d, NOW + DAY + MIN, 5, 60)).map(x => x.text)).toEqual(["late"]);
    });

    async function seedSent(n: number) {
        for (let i = 0; i < n; i++) {
            const id = await s.enqueue(d, "g@g.us", `s${i}`, NOW);
            await s.claimOutbox(d, NOW, 1);
            await s.markSent(d, id, true, NOW);
        }
        await s.enqueue(d, "g@g.us", "next", NOW);
    }

    it("no daily cap by default (max 0)", async () => {
        await seedSent(200);
        expect((await s.claimOutbox(d, NOW + MIN, 5)).map(x => x.text)).toEqual(["next"]);
    });

    it("explicit max keeps the ramped cap", async () => {
        await seedSent(60);
        expect(await s.claimOutbox(d, NOW + MIN, 5, 60)).toEqual([]);
    });

    it("manual pause blocks whatever max", async () => {
        await s.enqueue(d, "g@g.us", "x", NOW);
        await s.pauseFor(d, 1, NOW);
        expect(await s.claimOutbox(d, NOW + MIN, 5)).toEqual([]);
        expect(await s.claimOutbox(d, NOW + MIN, 5, 60)).toEqual([]);
    });

    it("pauseFor blocks until it expires", async () => {
        await s.enqueue(d, "g@g.us", "x", NOW);
        await s.pauseFor(d, 1, NOW);
        expect(await s.claimOutbox(d, NOW + 30 * MIN)).toEqual([]);
        expect(await s.claimOutbox(d, NOW + 61 * MIN)).toHaveLength(1);
    });

    it("purgeInbox keeps 89 days, drops 91", async () => {
        await s.recordInbox(d, { waId: "old", groupJid: "g", phone: "1", text: "t" }, NOW - 91 * DAY);
        await s.recordInbox(d, { waId: "new", groupJid: "g", phone: "1", text: "t" }, NOW - 89 * DAY);
        await s.purgeInbox(d, NOW);
        const r = await d.prepare("SELECT wa_id FROM wa_inbox").all<{ wa_id: string }>();
        expect(r.results.map(x => x.wa_id)).toEqual(["new"]);
    });

    it("crashed agent: one retake, then failed 'abandonné'", async () => {
        const id = await s.enqueue(d, "g@g.us", "x", NOW);
        expect(await s.claimOutbox(d, NOW)).toHaveLength(1);
        expect((await s.claimOutbox(d, NOW + 6 * MIN)).map(x => x.id)).toEqual([id]);
        expect(await s.claimOutbox(d, NOW + 12 * MIN)).toEqual([]);
        const row = await d.prepare("SELECT status, error FROM wa_outbox WHERE id=?").bind(id).first<any>();
        expect(row).toMatchObject({ status: "failed", error: "abandonné" });
    });

    it("markSent is guarded by status", async () => {
        const id = await s.enqueue(d, "g@g.us", "x", NOW);
        await s.claimOutbox(d, NOW);
        await s.markSent(d, id, true, NOW);
        await s.markSent(d, id, false, NOW + MIN, "late");
        await s.markSent(d, id, true, NOW + 2 * MIN);
        const row = await d.prepare("SELECT status, sent_at FROM wa_outbox WHERE id=?").bind(id).first<any>();
        expect(row).toMatchObject({ status: "sent", sent_at: NOW });
    });
});

describe("resetLine", () => {
    it("clears session and status, keeps pause and line_start", async () => {
        await s.putSession(d, "sealed");
        await s.saveState(d, { status: "logged_out", phone: "212600000000" });
        await s.pauseFor(d, 2, NOW);
        const before = await s.getState(d);
        await s.resetLine(d);
        const after = await s.getState(d);
        expect(after.status).toBe("idle");
        expect(after.phone).toBeNull();
        expect(await s.getSession(d)).toBeNull();
        expect(after.paused_until).toBe(before.paused_until);
        expect(after.line_start).toBe(before.line_start);
    });
});
