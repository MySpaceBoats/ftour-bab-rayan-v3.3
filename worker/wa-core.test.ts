import { describe, expect, it } from "vitest";
import {
    dailyCap,
    hasTag,
    normalizePhone,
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
        expect(hasTag("#MrJarvis")).toBe(true);
        expect(hasTag("  #mrjarvis ok")).toBe(true);
        expect(hasTag("salut\n#mrjarvis note: x")).toBe(true);
    });
    it("rejects non-tags", () => {
        expect(hasTag("#mrjarvis2")).toBe(false);
        expect(hasTag("x#mrjarvis")).toBe(false);
        expect(hasTag("mrjarvis")).toBe(false);
    });
    it("strips the tag and trims", () => {
        expect(stripTag("  #MrJarvis note: x ")).toBe("note: x");
        expect(stripTag("salut #mrjarvis")).toBe("salut");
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
