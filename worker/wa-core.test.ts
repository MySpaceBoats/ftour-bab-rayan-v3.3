import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
    dailyCap,
    hasTag,
    normalizePhone,
    parseConfirmation,
    openSession,
    phoneFromJid,
    sealSession,
    stripTag,
    typingMs,
} from "./wa-core";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const OTHER = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));

describe("hasTag / stripTag", () => {
    it("detects the tag", () => {
        expect(hasTag("#MrJar")).toBe(true);
        expect(hasTag("  #mrjar ok")).toBe(true);
        expect(hasTag("salut\n#mrjar note: x")).toBe(true);
    });
    it("rejects non-tags", () => {
        expect(hasTag("#mrjar2")).toBe(false);
        expect(hasTag("x#mrjar")).toBe(false);
        expect(hasTag("mrjar")).toBe(false);
    });
    it("strips the tag and trims", () => {
        expect(stripTag("  #MrJar note: x ")).toBe("note: x");
        expect(stripTag("salut #mrjar")).toBe("salut");
        expect(stripTag("#mrjar salut")).toBe("salut");
    });
    it.each(["hey jarvis salut", "Hey   Jarvis, salut", "ok HEY JARVIS", "#mrjar x"])("detects call phrase: %s", t => {
        expect(hasTag(t)).toBe(true);
    });
    it.each(["heyjarvis", "they jarvis", "hey jarvisme", "bonjour jarvis"])("rejects non call phrase: %s", t => {
        expect(hasTag(t)).toBe(false);
    });
    it("strips the call phrase with its comma", () => {
        expect(stripTag("Hey Jarvis, oui 3")).toBe("oui 3");
        expect(parseConfirmation(stripTag("Hey Jarvis, oui 3"))).toEqual({ verdict: "yes", id: 3 });
    });
});

describe("phones", () => {
    it("normalizes", () => {
        expect(normalizePhone("+212 6 12-34 56 78")).toBe("212612345678");
        expect(normalizePhone("212612345678:12@s.whatsapp.net")).toBe("212612345678");
        expect(normalizePhone("123")).toBe("");
    });
    it("extracts from jid", () => {
        expect(phoneFromJid("212612345678:12@s.whatsapp.net")).toBe("212612345678");
        expect(phoneFromJid("99999@lid")).toBe("");
        expect(phoneFromJid("123@g.us")).toBe("");
    });
});

describe("limits", () => {
    it("dailyCap", () => {
        expect(dailyCap(0)).toBe(15);
        expect(dailyCap(5)).toBe(30);
        expect(dailyCap(100)).toBe(60);
        expect(dailyCap(100, 40)).toBe(40);
    });
    it("typingMs", () => {
        expect(typingMs("")).toBe(800);
        expect(typingMs("x".repeat(1000))).toBe(6000);
    });
});

describe("session sealing", () => {
    it("round-trips", async () => {
        expect(await openSession(KEY, await sealSession(KEY, "abc"))).toBe("abc");
    });
    it("uses random IV", async () => {
        expect(await sealSession(KEY, "abc")).not.toBe(await sealSession(KEY, "abc"));
    });
    it("rejects wrong key", async () => {
        const sealed = await sealSession(KEY, "abc");
        await expect(openSession(OTHER, sealed)).rejects.toThrow();
    });
});

describe("parseConfirmation", () => {
    it("reconnait oui / non avec id optionnel", () => {
        expect(parseConfirmation("oui")).toEqual({ verdict: "yes" });
        expect(parseConfirmation("ok oui")).toEqual({ verdict: "yes" });
        expect(parseConfirmation("OUI 12")).toEqual({ verdict: "yes", id: 12 });
        expect(parseConfirmation("  Oui ! ")).toEqual({ verdict: "yes" });
        expect(parseConfirmation("non")).toEqual({ verdict: "no" });
        expect(parseConfirmation("annule 12")).toEqual({ verdict: "no", id: 12 });
    });
    it("tout le reste donne null", () => {
        for (const t of ["oui mais attends", "ouiii", "non merci je veux autre chose", "", "salut", "oui 12 13", "oui 0", "ok non"]) expect(parseConfirmation(t)).toBeNull();
    });
});

describe("normalizePhone local marocain", () => {
    it.each(["0664216938", "+212 664-216938", "212664216938"])("%s -> 212664216938", t => expect(normalizePhone(t)).toBe("212664216938"));
    it("étranger/0033 inchangé, court vide", () => {
        expect(normalizePhone("0033612345678")).toBe("0033612345678");
        expect(normalizePhone("+33 6 12 34 56 78")).toBe("33612345678");
        expect(normalizePhone("12345")).toBe("");
    });
});

describe("TAG synchronisé worker / wa-agent", () => {
    it("les deux regex littérales sont identiques", () => {
        const lit = (p: string) => /TAG\s*=\s*(\/.*\/[a-z]*);/.exec(readFileSync(p, "utf8"))?.[1];
        const a = lit("worker/wa-core.ts"), b = lit("wa-agent/context.mjs");
        expect(a).toBeTruthy();
        expect(a).toBe(b);
    });
});
