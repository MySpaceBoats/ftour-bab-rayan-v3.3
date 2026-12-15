import type { Env } from "./index";
import { getState } from "./wa-store";

type Stub = { fetch(r: Request): Promise<Response>; destroy?: () => Promise<void> };

const defaultStub = (env: Env): Stub => env.WA_AGENT!.get(env.WA_AGENT!.idFromName("main")) as unknown as Stub;

/** Starts or wakes the WhatsApp container (cron keep-alive). Skips when unconfigured or when WhatsApp logged the account out. */
export async function keepWaAgentAlive(env: Env, getStub: (env: Env) => Stub = defaultStub): Promise<"started" | "skipped"> {
    if (!env.WA_AGENT || !env.WA_AGENT_API || !env.WA_AGENT_SECRET || !env.WA_SESSION_KEY) return "skipped";
    if (env.DB && (await getState(env.DB)).status === "logged_out") return "skipped";
    await getStub(env).fetch(new Request("http://wa-agent/health"));
    return "started";
}

/** Reconnexion manuelle : détruit le conteneur (nouvelle connexion WhatsApp, nouvel hôte) puis le relance aussitôt. */
export async function restartWaAgent(env: Env, getStub: (env: Env) => Stub = defaultStub): Promise<"restarted" | "skipped"> {
    if (!env.WA_AGENT || !env.WA_AGENT_API || !env.WA_AGENT_SECRET || !env.WA_SESSION_KEY) return "skipped";
    await getStub(env).destroy?.().catch(() => undefined); // ponytail: déjà arrêté = rien à détruire
    await getStub(env).fetch(new Request("http://wa-agent/health"));
    return "restarted";
}
