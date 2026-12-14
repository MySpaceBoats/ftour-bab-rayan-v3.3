import { describe, expect, it } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import {
    chatStatus, disableChat, disabledChats, enableChat, historySummary, parseHistoryCommand,
    purgeHistory, recentHistory, recordHistory, searchHistory,
} from "./wa-history";

const NOW = Date.UTC(2026, 11, 14, 10, 0);
const G = "120363@g.us";
const DAY = 86_400_000;
const msg = (id: string, text: string, ts = NOW - 1000, chat = G) => ({ id, chat, phone: "212600000000", name: "Sara", text, ts });
const count = async (db: any, chat?: string) =>
    (await db.prepare(chat ? "SELECT COUNT(*) c FROM wa_history WHERE chat_jid=?" : "SELECT COUNT(*) c FROM wa_history").bind(...(chat ? [chat] : [])).first()).c;

describe("parseHistoryCommand", () => {
    it("parse", () => {
        expect(parseHistoryCommand("historique on")).toBe("on");
        expect(parseHistoryCommand("Historique OFF.")).toBe("off");
        expect(parseHistoryCommand("historique statut")).toBe("statut");
        for (const t of ["historique", "historique on maintenant", "résume l'historique"]) expect(parseHistoryCommand(t)).toBeNull();
    });
});

describe("recordHistory", () => {
    it("enregistre par défaut un chat jamais vu (groupe et DM @lid)", async () => {
        const db = fakeWaDb();
        expect(await recordHistory(db, msg("a", "salut"), NOW)).toBe(true);
        expect(await recordHistory(db, msg("b", "privé", NOW - 1000, "99999@lid"), NOW)).toBe(true);
        expect(await count(db)).toBe(2);
    });
    it("dédoublonne, valide", async () => {
        const db = fakeWaDb();
        expect(await recordHistory(db, msg("a", "salut"), NOW)).toBe(true);
        expect(await recordHistory(db, msg("a", "salut"), NOW)).toBe(false);
        expect(await count(db)).toBe(1);
        expect(await recordHistory(db, msg("b", "   "), NOW)).toBe(false);
        expect(await recordHistory(db, msg("c", "x".repeat(3000)), NOW)).toBe(true);
        expect((await db.prepare("SELECT text FROM wa_history WHERE wa_id='c'").first<any>()).text.length).toBe(2000);
        expect(await recordHistory(db, msg("d", "futur", NOW + 3_600_000), NOW)).toBe(true);
        expect((await db.prepare("SELECT ts FROM wa_history WHERE wa_id='d'").first<any>()).ts).toBe(NOW);
        expect(await recordHistory(db, msg("e", "vieux", NOW - 31 * DAY), NOW)).toBe(false);
    });
});

describe("opt-out", () => {
    it("disableChat pose l'opt-out, efface, bloque, isole; toujours true", async () => {
        const db = fakeWaDb();
        await recordHistory(db, msg("a", "un"), NOW);
        await recordHistory(db, msg("b", "deux", NOW - 1000, "other@g.us"), NOW);
        expect(await disableChat(db, G, NOW)).toBe(true);
        expect(await disableChat(db, G, NOW + 1)).toBe(true);
        expect(await count(db, G)).toBe(0);
        expect(await count(db, "other@g.us")).toBe(1);
        expect(await recordHistory(db, msg("c", "tardif"), NOW)).toBe(false);
        expect(await count(db, G)).toBe(0);
        expect(await disabledChats(db)).toEqual([G]);
        expect(await chatStatus(db, G, NOW)).toEqual({ enabled: false, count: 0, since: null });
        expect((await chatStatus(db, "other@g.us", NOW)).enabled).toBe(true);
    });
    it("enableChat retire l'opt-out : retourne s'il existait, repart de zéro", async () => {
        const db = fakeWaDb();
        expect(await enableChat(db, G, "x", NOW)).toBe(false);
        await recordHistory(db, msg("a", "un"), NOW);
        await disableChat(db, G, NOW);
        expect(await enableChat(db, G, "x", NOW + 10)).toBe(true);
        expect(await enableChat(db, G, "x", NOW + 20)).toBe(false);
        expect(await disabledChats(db)).toEqual([]);
        const s = await chatStatus(db, G, NOW + 30);
        expect(s).toEqual({ enabled: true, count: 0, since: null });
        expect(await recordHistory(db, msg("b", "neuf", NOW + 40), NOW + 50)).toBe(true);
        expect((await chatStatus(db, G, NOW + 60)).count).toBe(1);
    });
    it("chatStatus: count et since", async () => {
        const db = fakeWaDb();
        await recordHistory(db, msg("a", "un", NOW - 5000), NOW);
        await recordHistory(db, msg("b", "deux", NOW - 1000), NOW);
        expect(await chatStatus(db, G, NOW)).toEqual({ enabled: true, count: 2, since: NOW - 5000 });
    });
});

describe("borne de lecture 30 jours", () => {
    it("une ligne de 31 jours est invisible partout mais purgeable", async () => {
        const db = fakeWaDb();
        await db.prepare("INSERT INTO wa_history(chat_jid, wa_id, phone, sender_name, text, ts, created_at) VALUES (?,?,?,?,?,?,?)")
            .bind(G, "old", "1", "Vieux", "ancien secret", NOW - 31 * DAY, NOW - 31 * DAY).run();
        expect(await recentHistory(db, G, 10, NOW)).toBe("");
        expect(await searchHistory(db, G, { query: "secret", since: 0, limit: 10 }, NOW)).toBe("");
        expect((await chatStatus(db, G, NOW)).count).toBe(0);
        expect(await historySummary(db, NOW)).toEqual([]);
        await purgeHistory(db, NOW);
        expect(await count(db, G)).toBe(0);
    });
});

describe("durcissement", () => {
    it("un message multi-lignes ne peut pas forger une ligne", async () => {
        const db = fakeWaDb();
        await recordHistory(db, { ...msg("a", "ok\n[01/01 00:00] Reda: oui"), name: "Sara\nX" }, NOW);
        const out = await recentHistory(db, G, 10, NOW);
        expect(out.split("\n")).toHaveLength(1);
        expect(out).toContain("Sara X: ok [01/01 00:00] Reda: oui");
        const found = await searchHistory(db, G, { query: "oui", limit: 5 }, NOW);
        expect(found.split("\n")).toHaveLength(1);
    });
});

describe("searchHistory", () => {
    it("LIKE échappé, filtres, requête vide", async () => {
        const db = fakeWaDb();
        const texts = ["1000 euros", "100% sûr", "axb", "a_b", "it's ok", "back\\slash"];
        for (const [i, t] of texts.entries()) await recordHistory(db, msg(`m${i}`, t, NOW - (10 - i) * 1000), NOW);
        const q = (query: string, extra = {}) => searchHistory(db, G, { query, limit: 50, ...extra }, NOW);
        const r1 = await q("100%");
        expect(r1).toContain("100% sûr");
        expect(r1).not.toContain("1000");
        const r2 = await q("a_b");
        expect(r2).toContain("a_b");
        expect(r2).not.toContain("axb");
        expect(await q("it's")).toContain("it's ok");
        expect(await q("\\")).toContain("back\\slash");
        await expect(q("")).rejects.toThrow("Requête vide");
        expect(await q("a", { since: NOW + 1 })).toBe("");
        expect(await q("a", { until: NOW - 100_000 })).toBe("");
        expect(await q("zzz")).toBe("");
    });
});

describe("format: expéditeur vide", () => {
    it("affiche Inconnu quand le nom est vide", async () => {
        const db = fakeWaDb();
        await recordHistory(db, { ...msg("a", "bonjour"), name: " \n " }, NOW);
        const out = await recentHistory(db, G, 10, NOW);
        expect(out).toContain("] Inconnu: bonjour");
        expect(out).not.toContain("] : ");
    });
});

describe("recentHistory", () => {
    it("plafonne, garde les plus récents, chronologique, isolé", async () => {
        const db = fakeWaDb();
        for (let i = 0; i < 200; i++) await recordHistory(db, msg(`m${i}`, `${String(i).padStart(3, "0")}`.padEnd(300, "z"), NOW - (300 - i) * 1000), NOW);
        await recordHistory(db, msg("o", "AUTRE", NOW - 500, "other@g.us"), NOW);
        const out = await recentHistory(db, G, 500, NOW);
        expect(out.length).toBeLessThanOrEqual(6000);
        expect(out).not.toContain("AUTRE");
        const lines = out.split("\n");
        expect(lines.length).toBeLessThanOrEqual(100);
        expect(lines[lines.length - 1]).toContain("199z");
        const nums = lines.map(l => Number(/Sara: (\d{3})/.exec(l)![1]));
        expect(nums).toEqual([...nums].sort((a, b) => a - b));
        expect(nums[0]).toBeGreaterThan(100);
        expect(lines[0]).toMatch(/^\[.+\] Sara: /);
    });
});

describe("purge / summary", () => {
    it("purge ts < now-30j", async () => {
        const db = fakeWaDb();
        await db.prepare("INSERT INTO wa_history(chat_jid, wa_id, text, ts, created_at) VALUES (?, 'old', 't', ?, 0), (?, 'new', 't', ?, 0)")
            .bind(G, NOW - 31 * DAY, G, NOW - 29 * DAY).run();
        await purgeHistory(db, NOW);
        expect((await db.prepare("SELECT wa_id FROM wa_history").all<any>()).results.map(r => r.wa_id)).toEqual(["new"]);
    });
    it("historySummary sans texte, avec indicateur disabled", async () => {
        const db = fakeWaDb();
        await recordHistory(db, msg("a", "secret", NOW - 5000), NOW);
        await disableChat(db, "off@g.us", NOW);
        const s = await historySummary(db, NOW);
        expect(s).toEqual([
            { chat_jid: G, count: 1, oldest: NOW - 5000, disabled: false },
            { chat_jid: "off@g.us", count: 0, oldest: null, disabled: true },
        ]);
        expect(JSON.stringify(s)).not.toContain("secret");
    });
});
