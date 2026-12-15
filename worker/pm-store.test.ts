import { beforeEach, describe, expect, it } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import * as s from "./pm-store";

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const HOUR = 3_600_000;
let d: D1Like;
beforeEach(() => { d = fakeWaDb(); });

const auditCount = async () => (await d.prepare("SELECT COUNT(*) AS n FROM pm_audit").first<{ n: number }>())!.n;

describe("pm-store", () => {
    it("addNote then listNotes returns the note with author", async () => {
        const id = await s.addNote(d, "  acheter dattes ", "Reda", NOW);
        const notes = await s.listNotes(d);
        expect(notes).toEqual([{ id, text: "acheter dattes", author: "Reda", created_at: NOW }]);
    });

    it("addTask without due_at gives null; done tasks leave the open list", async () => {
        const id = await s.addTask(d, { title: "Appeler traiteur" }, NOW);
        const [t] = await s.listTasks(d, "open");
        expect(t.due_at).toBeNull();
        expect(t.status).toBe("open");
        await s.setTaskStatus(d, id, "done");
        expect(await s.listTasks(d, "open")).toHaveLength(0);
        expect(await s.listTasks(d, "done")).toHaveLength(1);
        expect(await s.listTasks(d)).toHaveLength(1);
    });

    it("rejects invalid text and dates", async () => {
        await expect(s.addReminder(d, { text: "   ", due_at: NOW }, NOW)).rejects.toThrow("Texte invalide");
        await expect(s.addReminder(d, { text: "ok", due_at: NaN }, NOW)).rejects.toThrow("Date invalide");
        await expect(s.addReminder(d, { text: "x".repeat(1001), due_at: NOW }, NOW)).rejects.toThrow("Texte invalide");
        await expect(s.addEvent(d, { title: "e", starts_at: 0 }, NOW)).rejects.toThrow("Date invalide");
        await expect(s.addTask(d, { title: "t", due_at: -5 }, NOW)).rejects.toThrow("Date invalide");
    });

    it("cancelReminder only affects pending reminders", async () => {
        const a = await s.addReminder(d, { text: "a", due_at: NOW + HOUR }, NOW);
        const b = await s.addReminder(d, { text: "b", due_at: NOW + HOUR }, NOW);
        await d.prepare("UPDATE pm_reminders SET status='sent', sent_at=? WHERE id=?").bind(NOW, b).run();
        await s.cancelReminder(d, a);
        await s.cancelReminder(d, b);
        const list = await s.listReminders(d);
        expect(list.find(r => r.id === a)?.status).toBe("cancelled");
        expect(list.find(r => r.id === b)?.status).toBe("sent");
    });

    it("listEvents omits past events and sorts by starts_at", async () => {
        await s.addEvent(d, { title: "tard", starts_at: NOW + 3 * HOUR }, NOW);
        await s.addEvent(d, { title: "passé", starts_at: NOW - HOUR }, NOW);
        await s.addEvent(d, { title: "tôt", starts_at: NOW + HOUR, ends_at: NOW + 2 * HOUR, notes: "n" }, NOW);
        const ev = await s.listEvents(d, NOW);
        expect(ev.map(e => e.title)).toEqual(["tôt", "tard"]);
        expect(ev[0]).toMatchObject({ ends_at: NOW + 2 * HOUR, notes: "n" });
    });

    it("listEvents keeps in-progress events (ends_at >= fromMs) and drops finished ones", async () => {
        await s.addEvent(d, { title: "en cours", starts_at: NOW - 2 * HOUR, ends_at: NOW + HOUR }, NOW);
        await s.addEvent(d, { title: "fini", starts_at: NOW - 3 * HOUR, ends_at: NOW - HOUR }, NOW);
        expect((await s.listEvents(d, NOW)).map(e => e.title)).toEqual(["en cours"]);
    });

    it("every write adds one audit row", async () => {
        const n = await s.addNote(d, "n", "Reda", NOW);
        expect(await auditCount()).toBe(1);
        await s.deleteNote(d, n, "Reda");
        expect(await auditCount()).toBe(2);
        const t = await s.addTask(d, { title: "t" }, NOW, "Reda");
        await s.setTaskStatus(d, t, "done", "Reda");
        await s.deleteTask(d, t, "Reda");
        expect(await auditCount()).toBe(5);
        const e = await s.addEvent(d, { title: "e", starts_at: NOW }, NOW, "Reda");
        await s.deleteEvent(d, e, "Reda");
        const r = await s.addReminder(d, { text: "r", due_at: NOW }, NOW, "Reda");
        await s.cancelReminder(d, r, "Reda");
        expect(await auditCount()).toBe(9);
        const last = await d.prepare("SELECT actor, action FROM pm_audit ORDER BY id DESC LIMIT 1").first<any>();
        expect(last.actor).toBe("Reda");
    });

    it("no-op writes add no audit row", async () => {
        const r = await s.addReminder(d, { text: "r", due_at: NOW }, NOW);
        await d.prepare("UPDATE pm_reminders SET status='sent' WHERE id=?").bind(r).run();
        const before = await auditCount();
        await s.cancelReminder(d, r);
        await s.cancelReminder(d, 999);
        await s.deleteNote(d, 999);
        await s.deleteTask(d, 999);
        await s.deleteEvent(d, 999);
        await s.setTaskStatus(d, 999, "done");
        expect(await auditCount()).toBe(before);
    });
});
