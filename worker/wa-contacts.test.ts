import { beforeEach, describe, expect, it } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import { knownJid, searchContacts, upsertContacts } from "./wa-contacts";
import { recordHistory } from "./wa-history";

let d: D1Like;
const count = async () => (await d.prepare("SELECT COUNT(*) AS n FROM wa_contacts").first<{ n: number }>())!.n;
beforeEach(() => { d = fakeWaDb(); });

describe("wa-contacts", () => {
    it("upsert is idempotent", async () => {
        const rows = [{ jid: "212600000001@s.whatsapp.net", name: "Amine", phone: "212600000001" }];
        expect(await upsertContacts(d, rows, 1)).toBe(1);
        expect(await upsertContacts(d, rows, 2)).toBe(1);
        expect(await count()).toBe(1);
    });
    it("empty name does not overwrite", async () => {
        await upsertContacts(d, [{ jid: "a@s.whatsapp.net", name: "Amine" }], 1);
        await upsertContacts(d, [{ jid: "a@s.whatsapp.net", name: "" }], 2);
        expect((await searchContacts(d, "amine"))[0].name).toBe("Amine");
    });
    it("ignores invalid rows, truncates batch and name", async () => {
        const rows: any[] = [{ name: "x" }, null, { jid: "" }];
        for (let i = 0; i < 250; i++) rows.push({ jid: `j${i}@s.whatsapp.net`, name: "n".repeat(300) });
        expect(await upsertContacts(d, rows, 1)).toBe(197);
        expect(await count()).toBe(197);
        expect((await d.prepare("SELECT MAX(LENGTH(name)) AS m FROM wa_contacts").first<{ m: number }>())!.m).toBe(120);
    });
    it("searches by name fragment (case/accents) and phone, exact first", async () => {
        await upsertContacts(d, [
            { jid: "1@s.whatsapp.net", name: "Aminé Benali", phone: "212611111111" },
            { jid: "2@s.whatsapp.net", name: "Amin", phone: "212622222222" },
            { jid: "3@g.us", name: "Équipe", kind: "group" },
        ], 1);
        expect((await searchContacts(d, "AMIN")).map(c => c.jid)).toEqual(["2@s.whatsapp.net", "1@s.whatsapp.net"]);
        expect((await searchContacts(d, "equipe"))[0].kind).toBe("group");
        expect((await searchContacts(d, "6222222")).map(c => c.jid)).toEqual(["2@s.whatsapp.net"]);
        expect(await searchContacts(d, "zzz")).toEqual([]);
    });
    it("weak (pushName) names are ~-prefixed, never overwrite a real name, and are searchable by @lid digits", async () => {
        await upsertContacts(d, [{ jid: "1@s.whatsapp.net", name: "Hind", phone: "1" }], 1);
        await upsertContacts(d, [{ jid: "1@s.whatsapp.net", name: "Fake", weak: true }, { jid: "115418773647518@lid", name: "Hind Ratib", weak: true }], 2);
        expect((await searchContacts(d, "hind")).map(c => c.name).sort()).toEqual(["Hind", "~Hind Ratib"]);
        expect((await searchContacts(d, "115418773647518")).map(c => c.jid)).toEqual(["115418773647518@lid"]);
        await upsertContacts(d, [{ jid: "115418773647518@lid", name: "Hind R.", weak: true }], 3);
        expect((await searchContacts(d, "115418773647518"))[0].name).toBe("~Hind R.");
    });

    it("people seen only in group history are found and sendable", async () => {
        await d.prepare("INSERT INTO wa_history(chat_jid, wa_id, phone, sender_name, text, ts, created_at) VALUES ('g@g.us','w1','212600000009','~Nayla Bennani','x',1,1)").run();
        const r = await searchContacts(d, "nayla");
        expect(r[0].jid).toBe("212600000009@s.whatsapp.net");
        expect(await knownJid(d, r[0].jid)).not.toBeNull();
    });

    it("knownJid via directory or history", async () => {
        await upsertContacts(d, [{ jid: "a@s.whatsapp.net", name: "A" }], 1);
        expect(await knownJid(d, "a@s.whatsapp.net")).toMatchObject({ name: "A" });
        expect(await knownJid(d, "h@g.us")).toBeNull();
        await recordHistory(d, { id: "m1", chat: "h@g.us", phone: "1", name: "x", text: "salut", ts: 1000 }, 1000);
        expect(await knownJid(d, "h@g.us")).toMatchObject({ jid: "h@g.us", kind: "group" });
    });
});
