import { describe, expect, it, vi } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import { setGroup } from "./wa-store";
import { addReminder, cancelReminder, listReminders } from "./pm-store";
import { sendDueReminders } from "./pm-reminders";

const NOW = 1_000_000;
const outbox = async (db: ReturnType<typeof fakeWaDb>) =>
    (await db.prepare("SELECT group_jid, text FROM wa_outbox ORDER BY id").all<{ group_jid: string; text: string }>()).results;

describe("sendDueReminders", () => {
    it("envoie un rappel échu une seule fois", async () => {
        const db = fakeWaDb();
        await setGroup(db, "g@g.us", "Equipe");
        await addReminder(db, { text: "Appeler le traiteur", due_at: NOW - 1 }, NOW - 10);
        expect(await sendDueReminders(db, NOW)).toBe(1);
        expect((await listReminders(db))[0].status).toBe("sent");
        expect(await outbox(db)).toEqual([{ group_jid: "g@g.us", text: "Rappel : Appeler le traiteur" }]);
        expect(await sendDueReminders(db, NOW)).toBe(0);
        expect(await outbox(db)).toHaveLength(1);
    });
    it("deux passages simultanés : une seule ligne", async () => {
        const db = fakeWaDb();
        await setGroup(db, "g@g.us", "Equipe");
        await addReminder(db, { text: "X", due_at: NOW - 1 }, NOW - 10);
        await Promise.all([sendDueReminders(db, NOW), sendDueReminders(db, NOW)]);
        expect(await outbox(db)).toHaveLength(1);
    });
    it("ignore un rappel futur", async () => {
        const db = fakeWaDb();
        await setGroup(db, "g@g.us", "Equipe");
        await addReminder(db, { text: "X", due_at: NOW + 60_000 }, NOW - 10);
        expect(await sendDueReminders(db, NOW)).toBe(0);
        expect(await outbox(db)).toHaveLength(0);
    });
    it("sans groupe, reste pending", async () => {
        const db = fakeWaDb();
        await addReminder(db, { text: "X", due_at: NOW - 1 }, NOW - 10);
        expect(await sendDueReminders(db, NOW)).toBe(0);
        expect((await listReminders(db))[0].status).toBe("pending");
        expect(await outbox(db)).toHaveLength(0);
    });
    it("n'envoie jamais un rappel annulé", async () => {
        const db = fakeWaDb();
        await setGroup(db, "g@g.us", "Equipe");
        const id = await addReminder(db, { text: "X", due_at: NOW - 1 }, NOW - 10);
        await cancelReminder(db, id);
        expect(await sendDueReminders(db, NOW)).toBe(0);
        expect(await outbox(db)).toHaveLength(0);
    });
    it("un enqueue en échec libère le rappel, les autres partent, le retry n'envoie qu'une fois", async () => {
        const real = fakeWaDb();
        await setGroup(real, "g@g.us", "Equipe");
        await addReminder(real, { text: "A", due_at: NOW - 2 }, NOW - 10);
        await addReminder(real, { text: "B", due_at: NOW - 1 }, NOW - 10);
        let failed = false;
        const db = {
            ...real,
            prepare: (q: string) => {
                if (!failed && q.includes("INSERT INTO wa_outbox")) {
                    failed = true;
                    throw new Error("boom");
                }
                return real.prepare(q);
            },
        } as typeof real;
        expect(await sendDueReminders(db, NOW)).toBe(1);
        const st = Object.fromEntries((await listReminders(real)).map(r => [r.text, r.status]));
        expect(st).toEqual({ A: "pending", B: "sent" });
        expect(await outbox(real)).toEqual([{ group_jid: "g@g.us", text: "Rappel : B" }]);
        expect(await sendDueReminders(db, NOW)).toBe(1);
        expect(await sendDueReminders(db, NOW)).toBe(0);
        expect((await outbox(real)).map(o => o.text)).toEqual(["Rappel : B", "Rappel : A"]);
    });
    it("si le release échoue aussi : deux logs d'erreur, pas d'exception", async () => {
        const real = fakeWaDb();
        await setGroup(real, "g@g.us", "Equipe");
        await addReminder(real, { text: "A", due_at: NOW - 1 }, NOW - 10);
        const db = {
            ...real,
            prepare: (q: string) => {
                if (q.includes("INSERT INTO wa_outbox")) throw new Error("boom");
                if (q.includes("SET status='pending'")) throw new Error("boom2");
                return real.prepare(q);
            },
        } as typeof real;
        const spy = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            expect(await sendDueReminders(db, NOW)).toBe(0);
            expect(spy.mock.calls.map(c => c[0])).toEqual(["[pm-reminders] enqueue failed", "[pm-reminders] release failed"]);
        } finally {
            spy.mockRestore();
        }
    });
});
