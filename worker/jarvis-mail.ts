// Boîtes mail MakerHost : le Worker n'ouvre aucune connexion IMAP/SMTP, il appelle le conteneur (wa-agent/mail.mjs) avec le secret partagé.
import type { ExtEnv } from "./jarvis-ext";

type Stub = { fetch(r: Request): Promise<Response> };
type NS = { idFromName(n: string): unknown; get(id: unknown): Stub };

export const MAIL_ADDR = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
/** Exclues du périmètre (décision de Reda) : refus aussi côté Worker, en plus du conteneur. */
export const MAIL_EXCLUDED = /@brighterminds\.fr$/i;

export async function mailCall(env: ExtEnv, op: string, body: Record<string, unknown>): Promise<any> {
    const ns = env.WA_AGENT as NS | undefined;
    if (!ns || !env.WA_AGENT_SECRET) throw new Error("conteneur indisponible (WA_AGENT / WA_AGENT_SECRET)");
    if (typeof body.box === "string" && MAIL_EXCLUDED.test(body.box.trim())) throw new Error("boîte exclue du périmètre");
    const r = await ns.get(ns.idFromName("main")).fetch(new Request("http://wa-agent/mail/" + op, { method: "POST", headers: { Authorization: "Bearer " + env.WA_AGENT_SECRET, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
    const j: any = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`Mail ${r.status} : ${j?.error ?? "erreur"}`);
    return j;
}

const fmt = (j: any) => JSON.stringify(j, null, 1).slice(0, 12000);
export const mailBoxes = async (env: ExtEnv) => fmt(await mailCall(env, "boxes", {}));
export const mailFolders = async (env: ExtEnv, box: string) => fmt(await mailCall(env, "folders", { box }));
export const mailList = async (env: ExtEnv, a: { box: string; folder?: string; unseen?: boolean; limit?: number }) => fmt(await mailCall(env, "list", a));
export const mailRead = async (env: ExtEnv, a: { box: string; uid: number; folder?: string }) => fmt(await mailCall(env, "read", a));
