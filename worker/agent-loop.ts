// Boucle d'agent partagée (Superassistant, Jarvis) : appel de modèles gratuits + boucle d'outils.
import type { Tool } from "./superassistant-tools";

export type Provider = { name: string; url: string; key: string; extra: Record<string, string>; models: string[] };
export type Msg = Record<string, unknown>;

export const clip = (s: string, n = 6000) => (s.length > n ? s.slice(0, n) + `\n… [tronqué : ${s.length - n} caractères]` : s);

/** Essaie chaque fournisseur/modèle gratuit jusqu'à une réponse ok. */
export async function call(ps: Provider[], body: object, timeout: number): Promise<{ r: Response; model: string } | { error: string }> {
  let last = "aucun modèle gratuit n'a répondu";
  for (const p of ps) {
    for (const model of p.models.slice(0, 3)) {
      let r: Response;
      try { r = await fetch(p.url, { method: "POST", headers: { Authorization: "Bearer " + p.key, "Content-Type": "application/json", ...p.extra }, body: JSON.stringify({ model, ...body }), signal: AbortSignal.timeout(timeout) }); } catch { last = p.name + " injoignable"; continue; }
      if (r.status === 401 || r.status === 403) { last = p.name + " a refusé la clé"; break; }
      if (!r.ok || !r.body) { last = p.name + " " + r.status; continue; }
      return { r, model };
    }
  }
  return { error: last };
}

/** Boucle d'agent : étapes non streamées avec outils, la dernière sans outils. null si aucun modèle ne gère les outils dès la 1re étape. */
export async function runAgent(ps: Provider[], system: string, history: Msg[], toolset: Tool[], maxSteps = 12): Promise<string | null> {
  const spec = toolset.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })), byName = Object.fromEntries(toolset.map(t => [t.name, t]));
  const msgs: Msg[] = [{ role: "system", content: system }, ...history];
  for (let i = 0; i <= maxSteps; i++) {
    const last = i === maxSteps, res = await call(ps, { messages: msgs, max_tokens: 2500, ...(last ? {} : { tools: spec, tool_choice: "auto" }) }, 45000);
    const m = "r" in res ? ((await res.r.json().catch(() => null)) as any)?.choices?.[0]?.message : null;
    if (!m) return i === 0 ? null : "Je n'ai pas pu terminer : aucun modèle n'a répondu à temps.";
    const calls = m.tool_calls ?? [];
    if (!calls.length) return m.content || "";
    msgs.push({ role: "assistant", content: m.content || "", tool_calls: calls });
    for (const c of calls) {
      const t = byName[c.function?.name]; let args: Record<string, any> = {}, out: string;
      try { args = JSON.parse(c.function?.arguments || "{}"); } catch { /* l'outil signalera l'argument manquant */ }
      try { if (!t) throw new Error("outil inconnu"); const v = await t.run(args); out = clip(typeof v === "string" ? v : JSON.stringify(v)); } catch (e) { out = "erreur : " + String((e as Error)?.message ?? e).slice(0, 300); }
      msgs.push({ role: "tool", tool_call_id: c.id, content: out });
    }
  }
  return "";
}
