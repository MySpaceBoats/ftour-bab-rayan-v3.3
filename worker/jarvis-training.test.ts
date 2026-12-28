// Régressions tirées de la conversation « #mrjar s'entraîne » (décembre 2026).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import { answerCommand } from "./jarvis";
import { jarvisTools } from "./jarvis-tools";
import { ACTIONS } from "./jarvis-registry";
import { parseConfirmation } from "./wa-core";
import { addMember } from "./wa-store";
import { handleWaAgentRequest } from "./wa-agent";

const NOW = Date.UTC(2026, 11, 21, 17, 0);
const actor = { phone: "212600000001", name: "Reda", level: "admin" as const };
const CHAT = "1@g.us";
const ENV = { OPENROUTER_API_KEY: "k" };
const call = (name: string, args: unknown, id: string) => ({ id, function: { name, arguments: JSON.stringify(args) } });
const reply = (message: unknown) => new Response(JSON.stringify({ choices: [{ message }], usage: { cost: 0 } }), { status: 200 });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

/** Fait appeler les outils au modèle puis renvoie leurs résultats. */
async function run(db: ReturnType<typeof fakeWaDb>, calls: unknown[]): Promise<string[]> {
    fetchMock.mockResolvedValueOnce(reply({ content: "", tool_calls: calls })).mockResolvedValueOnce(reply({ content: "ok" }));
    await answerCommand(ENV, db, { actor, text: "#mrjar change le prix", context: [], chat: CHAT }, NOW);
    const msgs = JSON.parse(fetchMock.mock.calls.at(-1)![1].body).messages;
    return msgs.filter((m: any) => m.role === "tool").map((m: any) => m.content);
}
const exec = (sql: string) => call("propose_action", { kind: "db_exec", payload: { sql } }, "p");

describe("proposer après une lecture", () => {
    async function seed() {
        const db = fakeWaDb();
        await db.prepare("CREATE TABLE t_demo (id INTEGER, price INTEGER, note TEXT)").run();
        await db.prepare("INSERT INTO t_demo VALUES (1, 5, '')").run();
        return db;
    }
    const read = call("history_recent", {}, "h");

    it("« change le prix » : lecture puis proposition db_exec acceptée", async () => {
        const out = await run(await seed(), [read, exec("UPDATE t_demo SET price=30 WHERE id=1")]);
        expect(out[1]).toContain("Proposition #");
    });
    it("toujours refusé après lecture : résumé tronqué (requête trop longue) ou autre action", async () => {
        const long = `UPDATE t_demo SET note='${"a".repeat(420)}' WHERE id=1`;
        const out = await run(await seed(), [read, exec(long), call("propose_action", { kind: "sh_run", payload: { command: "ls" } }, "s")]);
        expect(out[1]).toContain("Écriture refusée");
        expect(out[2]).toContain("Écriture refusée");
    });
});

describe("rappels", () => {
    it("une heure déjà passée est refusée au lieu de partir tout de suite ; l'heure programmée est renvoyée", async () => {
        const out = await run(fakeWaDb(), [
            call("reminder_add", { text: "test", due: "2026-12-21T09:00" }, "a"),
            call("reminder_add", { text: "test", due: "2026-12-22T14:10" }, "b"),
        ]);
        expect(out[0]).toContain("déjà passée");
        expect(out[1]).toContain("14:10");
    });
});

describe("contexte", () => {
    it("le modèle reçoit ses dernières réponses dans cette conversation (suivi sans relire l'historique)", async () => {
        const db = fakeWaDb();
        const put = (chat: string, text: string) => db.prepare("INSERT INTO wa_outbox(group_jid, text, created_at) VALUES (?, ?, ?)").bind(chat, text, NOW - 60_000).run();
        await put(CHAT, "Deux doublons trouvés.");
        await put("2@g.us", "autre conversation");
        fetchMock.mockResolvedValue(reply({ content: "ok" }));
        await answerCommand(ENV, db, { actor, text: "#mrjar nettoie-les", context: [], chat: CHAT }, NOW);
        const all = JSON.stringify(JSON.parse(fetchMock.mock.calls[0][1].body).messages.slice(1));
        expect(all).toContain("Deux doublons trouvés.");
        expect(all).not.toContain("autre conversation");
    });
});

describe("self-talk", () => {
    const SELF = "212600000001@s.whatsapp.net";
    it("conversation privée : les échanges récents arrivent en vrais tours (« ID 5 » se comprend)", async () => {
        const db = fakeWaDb(), at = NOW - 60_000;
        await db.prepare("INSERT INTO wa_inbox(wa_id, group_jid, phone, text, created_at) VALUES ('a', ?, 'x', '#mrjar change le prix', ?)").bind(SELF, at).run();
        await db.prepare("INSERT INTO wa_outbox(group_jid, text, created_at) VALUES (?, 'Laquelle, ID 3 ou 5 ?', ?)").bind(SELF, at).run();
        fetchMock.mockResolvedValue(reply({ content: "ok" }));
        await answerCommand(ENV, db, { actor, text: "#mrjar ID 5", context: [], chat: SELF }, NOW);
        const msgs = JSON.parse(fetchMock.mock.calls[0][1].body).messages.slice(1);
        expect(msgs.map((m: any) => [m.role, m.content])).toEqual([["user", "change le prix"], ["assistant", "Laquelle, ID 3 ou 5 ?"], ["user", "ID 5"]]);
    });
    it("« Mrjar oui » sans # est une confirmation", () => {
        expect(parseConfirmation("Mrjar oui")).toEqual({ verdict: "yes" });
        expect(parseConfirmation("mrjar, non 4")).toEqual({ verdict: "no", id: 4 });
        expect(parseConfirmation("mrjar oui mais plus tard")).toBeNull();
    });
    it("les actions existantes sont toutes annoncées au modèle", async () => {
        const d = jarvisTools(fakeWaDb(), actor, NOW).find(t => t.name === "propose_action")!.description;
        for (const k of Object.keys(ACTIONS)) expect(d).toContain(k);
    });
});

describe("vocal transféré", () => {
    it("en privé admin : transcrit et enregistré, jamais exécuté", async () => {
        const db = fakeWaDb(), phone = "212612345678";
        await addMember(db, { phone, name: "Reda", level: "admin" });
        const answer = vi.fn(async () => "");
        const send = async (id: string, forwarded: boolean) => (await handleWaAgentRequest(new Request("https://x/api/wa-agent/audio", {
            method: "POST", headers: { Authorization: "Bearer s" },
            body: JSON.stringify({ id, chat: phone + "@s.whatsapp.net", from: phone + "@s.whatsapp.net", audio: "AAAA", seconds: 3, forwarded }),
        }), { DB: db, WA_AGENT_SECRET: "s", AI: { run: async () => ({ text: "supprime tout" }) } }, {}, undefined, answer))!.json() as Promise<any>;
        expect(await send("T1", true)).toEqual({ result: "stored", triggered: false });
        expect(answer).not.toHaveBeenCalled();
        expect((await send("T2", false)).triggered).toBe(true);
    });
});
