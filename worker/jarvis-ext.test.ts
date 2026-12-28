import { afterEach, describe, expect, it, vi } from "vitest";
import { cfPurge, cfRollback, cfStatus, emailLog, emailRetry, emailSend } from "./jarvis-ext";
import { ACTIONS, validateAction } from "./jarvis-registry";

const V = "11111111-2222-3333-4444-555555555555", E = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const env = { CLOUDFLARE_API_TOKEN: "cf", CLOUDFLARE_ACCOUNT_ID: "acc", RESEND_API_KEY: "re" };
const calls: { url: string; method: string; body?: any }[] = [];
const stub = (routes: Record<string, unknown>) => vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
    calls.push({ url: u, method: i?.method ?? "GET", body: i?.body ? JSON.parse(String(i.body)) : undefined });
    const k = Object.keys(routes).find(r => u.includes(r));
    return new Response(JSON.stringify(k ? routes[k] : { success: false, errors: [{ message: "route inconnue" }] }), { status: k ? 200 : 404 });
});
afterEach(() => { vi.unstubAllGlobals(); calls.length = 0; });

describe("Cloudflare", () => {
    it("refuse sans secrets", async () => { await expect(cfStatus({})).rejects.toThrow(/non configuré/); });
    it("statut : versions du Worker et déploiements du site", async () => {
        stub({ "/deployments?per_page": { success: true, result: [{ created_on: "d2", environment: "production", latest_stage: { name: "deploy", status: "success" }, url: "https://x.pages.dev" }] }, "/workers/scripts/": { success: true, result: { deployments: [{ created_on: "d1", versions: [{ version_id: V, percentage: 100 }] }] } } });
        const t = await cfStatus(env);
        expect(t).toContain(V); expect(t).toContain("https://x.pages.dev");
    });
    it("purge : zone cherchée puis purge_everything", async () => {
        stub({ "/zones?name=": { success: true, result: [{ id: "z1" }] }, "/purge_cache": { success: true, result: {} } });
        await cfPurge(env);
        expect(calls.at(-1)!.body).toEqual({ purge_everything: true });
    });
    it("retour arrière : seulement vers une version récente du Worker", async () => {
        stub({ "/deployments": { success: true, result: { deployments: [{ versions: [{ version_id: V, percentage: 100 }] }] } } });
        await expect(cfRollback(env, "22222222-2222-3333-4444-555555555555")).rejects.toThrow(/absente/);
        await expect(cfRollback(env, "pas-un-uuid")).rejects.toThrow(/invalide/);
        await cfRollback(env, V);
        expect(calls.at(-1)!.method).toBe("POST"); expect(calls.at(-1)!.body.versions).toEqual([{ percentage: 100, version_id: V }]);
    });
});

describe("Resend", () => {
    it("journal des envois", async () => {
        stub({ "/emails?limit": { data: [{ id: E, to: ["a@b.ma"], subject: "Bonjour", created_at: "t", last_event: "delivered" }] } });
        expect(await emailLog(env, 5)).toContain("delivered");
    });
    it("envoi : expéditeur fixe, un seul destinataire, signature ajoutée", async () => {
        stub({ "/emails": { id: "x1" } });
        await emailSend(env, { to: "a@b.ma", subject: "S", text: "T" });
        const b = calls.at(-1)!.body; expect(b.to).toEqual(["a@b.ma"]); expect(b.from).toContain("ftourbabrayan.ma"); expect(b.text).toContain("Mr. Jar");
    });
    it("relance : même contenu, refus si plusieurs destinataires", async () => {
        stub({ [`/emails/${E}`]: { to: ["a@b.ma"], subject: "S", html: "<p>x</p>" }, "/emails": { id: "x2" } });
        await emailRetry(env, E);
        expect(calls.at(-1)!.body).toMatchObject({ to: ["a@b.ma"], subject: "S", html: "<p>x</p>" });
        stub({ [`/emails/${E}`]: { to: ["a@b.ma", "c@d.ma"], subject: "S", text: "x" } });
        await expect(emailRetry(env, E)).rejects.toThrow(/seul destinataire/);
    });
});

describe("actions proposées", () => {
    const db = {} as any;
    it("réservées aux admins", async () => {
        for (const k of ["cf_purge_cache", "cf_rollback", "site_deploy", "email_send", "email_retry"]) {
            expect(ACTIONS[k].minLevel).toBe("admin");
            expect(await validateAction(k, {}, "member", db)).toMatchObject({ ok: false });
        }
    });
    it("validation des charges", async () => {
        expect(await validateAction("cf_rollback", { version_id: "x" }, "admin", db)).toMatchObject({ ok: false });
        expect(await validateAction("cf_rollback", { version_id: V }, "admin", db)).toMatchObject({ ok: true });
        expect(await validateAction("email_send", { to: "a@b.ma", subject: "S\nBcc: x", text: "t" }, "admin", db)).toMatchObject({ ok: false });
        expect(await validateAction("email_send", { to: "a@b.ma, c@d.ma", subject: "S", text: "t" }, "admin", db)).toMatchObject({ ok: false });
        expect(await validateAction("email_send", { to: "a@b.ma", subject: "S", text: "salut #mrjar" }, "admin", db)).toMatchObject({ ok: false });
        const ok: any = await validateAction("email_send", { to: "A@B.ma", subject: "S", text: "Bonjour" }, "admin", db);
        expect(ok.ok).toBe(true); expect(ok.summary).toContain("Bonjour"); expect(ok.payload.to).toBe("a@b.ma");
        expect(await validateAction("email_retry", { email_id: E }, "admin", db)).toMatchObject({ ok: true });
    });
});
