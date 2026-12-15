import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Like } from "./gallery-d1";
import { fakeWaDb } from "./wa-test-utils";
import * as s from "./wa-store";
import { handleWaAgentRequest, type WaEnv } from "./wa-agent";
import { disableChat } from "./wa-history";
import { MAX_AUDIO_BYTES, MAX_AUDIO_SECONDS, spokenTrigger, transcribe } from "./wa-audio";

describe("spokenTrigger", () => {
    it.each(["hey Jarvis, quel temps", "Mister Jarvis", "jarvis", "Mr. Jarvis il pleut ?", "Jarvice, ouvre demain", "Mr Jarves", "Monsieur Jarvi"])("true: %s", t => expect(spokenTrigger(t)).toBe(true));
    it.each(["le jardin", "jarvisation", "bonjour"])("false: %s", t => expect(spokenTrigger(t)).toBe(false));
});

describe("transcribe", () => {
    it("trims, clips to 2000 and calls whisper with base64", async () => {
        const run = vi.fn(async () => ({ text: "  " + "a".repeat(2500) + "  " }));
        const t = await transcribe({ run }, "QUJD");
        expect(t).toBe("a".repeat(2000));
        expect(run).toHaveBeenCalledWith("@cf/openai/whisper-large-v3-turbo", { audio: "QUJD" });
    });
    it("null on failure, empty or non-string", async () => {
        expect(await transcribe({ run: async () => { throw new Error("x"); } }, "QQ==")).toBeNull();
        expect(await transcribe({ run: async () => ({ text: "   " }) }, "QQ==")).toBeNull();
        expect(await transcribe({ run: async () => ({ text: 5 }) }, "QQ==")).toBeNull();
        expect(await transcribe({ run: async () => null }, "QQ==")).toBeNull();
    });
});

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const G = "120363@g.us";
const OK = "212612345678@s.whatsapp.net";
const STRANGER = "212699999999@s.whatsapp.net";
let d: D1Like;
const queued = async () => (await d.prepare("SELECT text FROM wa_outbox ORDER BY id").all<{ text: string }>()).results.map(r => r.text);
const hist = async () => (await d.prepare("SELECT wa_id, sender_name, text FROM wa_history ORDER BY id").all<{ wa_id: string; sender_name: string; text: string }>()).results;

beforeEach(async () => {
    d = fakeWaDb();
    await s.setGroup(d, G, "Equipe");
    await s.addMember(d, { phone: "212612345678", name: "Reda", level: "admin" });
    await s.saveState(d, { status: "connected", phone: "212612345678" });
});

describe("POST /audio", () => {
    const run = vi.fn();
    const env = (over: Partial<WaEnv> = {}): WaEnv => ({ DB: d, WA_AGENT_SECRET: "sek", AI: { run } as any, ...over } as WaEnv);
    const call = (body: unknown, e: WaEnv = env()) =>
        handleWaAgentRequest(new Request("https://x.test/api/wa-agent/audio", { method: "POST", headers: { Authorization: "Bearer sek" }, body: JSON.stringify(body) }), e, {}, undefined, async () => "Réponse")!;
    const audio = (over: Record<string, unknown> = {}) => ({ id: "a1", chat: G, from: OK, audio: "QUJD", ...over });
    beforeEach(() => { run.mockReset(); run.mockResolvedValue({ text: "Jarvis, quel temps ?" }); });

    it("member voice with Jarvis: stored and triggered, reply queued", async () => {
        expect(await (await call(audio())).json()).toEqual({ result: "stored", triggered: true });
        expect((await hist())[0].text).toBe("🎤 Jarvis, quel temps ?");
        expect(await queued()).toEqual(["Réponse"]);
    });
    it("no trigger: stored only", async () => {
        run.mockResolvedValue({ text: "salut tout le monde" });
        expect(await (await call(audio())).json()).toEqual({ result: "stored", triggered: false });
        expect((await hist())[0].text).toBe("🎤 salut tout le monde");
        expect(await queued()).toEqual([]);
    });
    it("non-member with Jarvis in configured group: stored with ~name, no refusal queued", async () => {
        expect(await (await call(audio({ from: STRANGER, name: "Bob" }))).json()).toEqual({ result: "stored", triggered: false });
        expect((await hist())[0].sender_name).toBe("~Bob");
        expect(await queued()).toEqual([]);
    });
    it("fromMe without from uses the line number", async () => {
        expect(await (await call(audio({ from: undefined, fromMe: true }))).json()).toEqual({ result: "stored", triggered: true });
        expect(await queued()).toEqual(["Réponse"]);
    });
    it("too long or too heavy: ignored, no AI call", async () => {
        expect(await (await call(audio({ seconds: MAX_AUDIO_SECONDS + 1 }))).json()).toEqual({ result: "ignored", triggered: false });
        const big = "A".repeat(Math.ceil((MAX_AUDIO_BYTES + 10) * 4 / 3));
        expect(await (await call(audio({ audio: big }))).json()).toEqual({ result: "ignored", triggered: false });
        expect(run).not.toHaveBeenCalled();
    });
    it("no AI binding or AI throws: ignored", async () => {
        expect(await (await call(audio(), env({ AI: undefined }))).json()).toEqual({ result: "ignored", triggered: false });
        run.mockRejectedValue(new Error("boom"));
        expect(await (await call(audio({ id: "a2" }))).json()).toEqual({ result: "ignored", triggered: false });
        expect(await hist()).toEqual([]);
    });
    it("invalid fields: 400", async () => {
        expect((await call({ id: "x", chat: G })).status).toBe(400);
    });
    it("opt-out: not stored", async () => {
        await disableChat(d, G, NOW);
        run.mockResolvedValue({ text: "salut" });
        expect(await (await call(audio())).json()).toEqual({ result: "ignored", triggered: false });
        expect(await hist()).toEqual([]);
    });
    it("history command transcript is not stored but is processed", async () => {
        run.mockResolvedValue({ text: "Jarvis, historique off." });
        const j = await (await call(audio())).json();
        expect(j).toEqual({ result: "ignored", triggered: true });
        expect(await hist()).toEqual([]);
        expect(await queued()).toEqual(["Historique désactivé et effacé pour cette conversation."]);
    });
    it("duplicate id: no second reply", async () => {
        await call(audio());
        await call(audio());
        expect(await queued()).toEqual(["Réponse"]);
    });
});
