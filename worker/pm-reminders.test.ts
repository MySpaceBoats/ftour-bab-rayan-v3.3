import { describe, expect, it } from "vitest";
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
});
