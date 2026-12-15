// Boucle d'agent partagée (Superassistant, Jarvis) : appel de modèles gratuits + boucle d'outils.
import type { Tool } from "./superassistant-tools";

export type Provider = { name: string; url: string; key: string; extra: Record<string, string>; models: string[] };
export type Msg = Record<string, unknown>;

export const clip = (s: string, n = 60_000) => (s.length > n ? s.slice(0, n) + `\n… [tronqué : ${s.length - n} caractères]` : s);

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

export const LEAK_SAFE = "Je n'ai pas réussi à traiter la demande, reformule s'il te plaît.";
const LEAK_RE = /<\/?[｜|]DSML[｜|]|<\/?(?:tool_call|function_calls)>|<invoke\s+name=/i;
export const hasToolMarkup = (s: string) => LEAK_RE.test(s);
const BAR = "[｜|]";
/** Extrait les appels d'un bloc DSML écrit en texte ; null si le format n'est pas fiable. */
function parseDsml(s: string): { name: string; args: Record<string, any> }[] | null {
  const out: { name: string; args: Record<string, any> }[] = [];
  const inv = new RegExp(`<${BAR}DSML${BAR}invoke\\s+name="([^"]+)"\\s*>([\\s\\S]*?)</${BAR}DSML${BAR}invoke>`, "g");
  for (let m; (m = inv.exec(s)); ) {
    const args: Record<string, any> = {};
    const par = new RegExp(`<${BAR}DSML${BAR}parameter\\s+name="([^"]+)"([^>]*)>([\\s\\S]*?)</${BAR}DSML${BAR}parameter>`, "g");
    for (let q; (q = par.exec(m[2])); ) {
      const v = q[3].trim();
      if (/string="false"/.test(q[2])) { try { args[q[1]] = JSON.parse(v); continue; } catch { return null; } }
      args[q[1]] = v;
    }
    out.push({ name: m[1], args });
  }
  return out.length ? out : null;
}

/** Reprise sur plusieurs messages : passé le délai, la boucle s'arrête entre deux étapes et rend son état (messages, étape) au lieu de répondre. */
export type AgentState = { deadline: number; msgs?: Msg[]; step?: number; pending?: boolean; budget?: number; spent?: number; budgetHit?: boolean; failed?: boolean; model?: string; estimated?: boolean };

/** Coût d'un appel en dollars : « usage.cost » d'OpenRouter, sinon estimation au tarif Sonnet (2 $ / 10 $ par million de tokens). */
const costOf = (u: any): number => (typeof u?.cost === "number" ? u.cost : ((u?.prompt_tokens ?? 0) * 2 + (u?.completion_tokens ?? 0) * 10) / 1e6);

/** Boucle d'agent : étapes non streamées avec outils, la dernière sans outils. null si aucun modèle ne gère les outils dès la 1re étape. */
export async function runAgent(ps: Provider[], system: string, history: Msg[], toolset: Tool[], maxSteps = 12, st?: AgentState): Promise<string | null> {
  const spec = toolset.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })), byName = Object.fromEntries(toolset.map(t => [t.name, t]));
  const msgs: Msg[] = st?.msgs ?? [{ role: "system", content: system }, ...history];
  let retried = false;
  for (let i = st?.step ?? 0; i <= maxSteps; i++) {
    if (st && i < maxSteps && Date.now() > st.deadline) { st.msgs = msgs; st.step = i; st.pending = true; return ""; }
    // Budget en dollars (cumulé sur toutes les tranches) : une fois dépassé, un dernier appel SANS outils conclut avec ce qui est déjà trouvé.
    const over = !!st?.budget && (st.spent ?? 0) >= st.budget;
    if (over && !st!.budgetHit) { st!.budgetHit = true; msgs.push({ role: "user", content: "Budget de calcul atteint : conclus maintenant avec ce que tu as déjà trouvé, sans nouvel outil, et dis clairement ce qui reste à vérifier." }); }
    const last = i === maxSteps || over, res = await call(ps, { messages: msgs, max_tokens: 2500, usage: { include: true }, ...(last ? {} : { tools: spec, tool_choice: "auto" }) }, 20000);
    const j = "r" in res ? ((await res.r.json().catch(() => null)) as any) : null;
    if (st) { st.spent = (st.spent ?? 0) + costOf(j?.usage); if (typeof j?.usage?.cost !== "number") st.estimated = true; if ("r" in res) st.model = res.model; }
    const m = j?.choices?.[0]?.message;
    if (!m) { if (st) st.failed = true; return i === 0 ? null : "Je n'ai pas pu terminer : aucun modèle n'a répondu à temps."; }
    let calls = m.tool_calls ?? [];
    if (!calls.length && typeof m.content === "string" && hasToolMarkup(m.content)) {
      // Le modèle a écrit son appel d'outil en texte : jamais envoyé au chat.
      const parsed = last ? null : parseDsml(m.content);
      if (parsed && parsed.every(p => byName[p.name])) calls = parsed.map((p, k) => ({ id: `dsml-${i}-${k}`, function: { name: p.name, arguments: JSON.stringify(p.args) } }));
      else if (!retried && !last) { retried = true; msgs.push({ role: "user", content: "Rappel système : utilise l'interface d'appel d'outils structurée, n'écris jamais de balises d'appel d'outil dans ta réponse." }); continue; }
      else return LEAK_SAFE;
    }
    if (!calls.length) return m.content || "";
    msgs.push({ role: "assistant", content: hasToolMarkup(String(m.content || "")) ? "" : m.content || "", tool_calls: calls });
    for (const c of calls) {
      const t = byName[c.function?.name]; let args: Record<string, any> = {}, out: string;
      try { args = JSON.parse(c.function?.arguments || "{}"); } catch { /* l'outil signalera l'argument manquant */ }
      try { if (!t) throw new Error("outil inconnu"); const v = await t.run(args); out = clip(typeof v === "string" ? v : JSON.stringify(v)); } catch (e) { out = "erreur : " + String((e as Error)?.message ?? e).slice(0, 300); }
      msgs.push({ role: "tool", tool_call_id: c.id, content: out });
    }
  }
  return "";
}
