// Jarvis : connexions Cloudflare (état, cache, retour arrière) et Resend (journal, envoi, relance). Propriétaire seule ; toute écriture passe par propose_action + « oui ».
export type ExtEnv = { CLOUDFLARE_API_TOKEN?: string; CLOUDFLARE_ACCOUNT_ID?: string; RESEND_API_KEY?: string; EMAIL_PROVIDER_KEY?: string; WA_AGENT?: unknown; WA_AGENT_SECRET?: string; JARVIS_FILES?: unknown };

export const WORKER = "ftour-bab-rayan-v2", PAGES = "ftour-bab-rayan-v3-3", ZONE = "ftourbabrayan.ma";
const FROM = "Ftour Bab Rayan <noreply@ftourbabrayan.ma>", REPLY = "contact@ftourbabrayan.ma", SIGN = "\n\n— Mr. Jar, l'assistant personnel de Reda";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export const isVersionId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export const isResendId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

async function cf(env: ExtEnv, path: string, init: RequestInit = {}): Promise<any> {
    if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) throw new Error("Cloudflare non configuré (secrets CLOUDFLARE_API_TOKEN et CLOUDFLARE_ACCOUNT_ID)");
    const r = await fetch("https://api.cloudflare.com/client/v4" + path, { ...init, headers: { Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN, "Content-Type": "application/json" } });
    const j: any = await r.json().catch(() => null);
    if (!r.ok || !j?.success) throw new Error(`Cloudflare ${r.status} : ${j?.errors?.[0]?.message ?? "erreur"}`);
    return j.result;
}
const acc = (env: ExtEnv) => `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}`;

/** Versions du Worker en production + derniers déploiements du site (Pages). Lecture seule. */
export async function cfStatus(env: ExtEnv): Promise<string> {
    const [w, p] = await Promise.all([
        cf(env, `${acc(env)}/workers/scripts/${WORKER}/deployments`),
        cf(env, `${acc(env)}/pages/projects/${PAGES}/deployments?per_page=5`),
    ]);
    const ws = (w.deployments ?? []).slice(0, 5).map((d: any) => `- ${d.created_on} · version ${(d.versions ?? []).map((v: any) => `${v.version_id} (${v.percentage}%)`).join(", ")}`);
    const ps = (p ?? []).slice(0, 5).map((d: any) => `- ${d.created_on} · ${d.environment} · ${d.latest_stage?.name}/${d.latest_stage?.status} · ${d.url}`);
    return `Worker ${WORKER} (du plus récent) :\n${ws.join("\n") || "aucun"}\nSite Pages ${PAGES} :\n${ps.join("\n") || "aucun"}`;
}

export async function cfPurge(env: ExtEnv): Promise<string> {
    const z = (await cf(env, `/zones?name=${ZONE}`))?.[0];
    if (!z?.id) throw new Error("zone introuvable : " + ZONE);
    await cf(env, `/zones/${z.id}/purge_cache`, { method: "POST", body: JSON.stringify({ purge_everything: true }) });
    return `Cache de ${ZONE} vidé`;
}

/** Rétablit une version déjà déployée du Worker (doit figurer parmi ses déploiements récents). */
export async function cfRollback(env: ExtEnv, versionId: string): Promise<string> {
    if (!isVersionId(versionId)) throw new Error("identifiant de version invalide");
    const known = ((await cf(env, `${acc(env)}/workers/scripts/${WORKER}/deployments`)).deployments ?? []).flatMap((d: any) => (d.versions ?? []).map((v: any) => v.version_id));
    if (!known.includes(versionId)) throw new Error("version absente des déploiements récents du Worker : utilise cf_status");
    await cf(env, `${acc(env)}/workers/scripts/${WORKER}/deployments`, { method: "POST", body: JSON.stringify({ strategy: "percentage", versions: [{ percentage: 100, version_id: versionId }] }) });
    return `Worker ${WORKER} revenu à la version ${versionId}`;
}

const rkey = (env: ExtEnv) => { const k = env.RESEND_API_KEY || env.EMAIL_PROVIDER_KEY; if (!k) throw new Error("Resend non configuré (secret RESEND_API_KEY)"); return k; };
async function rs(env: ExtEnv, path: string, init: RequestInit = {}): Promise<any> {
    const r = await fetch("https://api.resend.com" + path, { ...init, headers: { Authorization: "Bearer " + rkey(env), "Content-Type": "application/json" } });
    const j: any = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`Resend ${r.status} : ${j?.message ?? "erreur"}`);
    return j;
}

/** Derniers envois (statut de livraison, rebonds, plaintes). Lecture seule. */
export async function emailLog(env: ExtEnv, limit = 20): Promise<string> {
    const n = Math.max(1, Math.min(Math.trunc(limit) || 20, 50));
    const rows: any[] = (await rs(env, `/emails?limit=${n}`)).data ?? [];
    return rows.slice(0, n).map(e => `${e.created_at} · ${e.id} · à ${[].concat(e.to ?? []).join(", ")} · « ${String(e.subject ?? "").slice(0, 80)} » · ${e.last_event ?? "?"}`).join("\n") || "aucun envoi";
}

export async function emailSend(env: ExtEnv, o: { to: string; subject: string; text: string }): Promise<string> {
    const j = await rs(env, "/emails", { method: "POST", body: JSON.stringify({ from: FROM, reply_to: REPLY, to: [o.to], subject: o.subject, text: o.text + SIGN }) });
    return `E-mail envoyé à ${o.to} (${j.id})`;
}

/** Renvoie le même e-mail (même destinataire, objet et contenu) à partir de son id Resend. */
export async function emailRetry(env: ExtEnv, id: string): Promise<string> {
    if (!isResendId(id)) throw new Error("identifiant d'e-mail invalide");
    const e = await rs(env, `/emails/${id}`), to = [].concat(e.to ?? []);
    if (to.length !== 1 || !EMAIL.test(String(to[0]))) throw new Error("relance limitée aux e-mails à un seul destinataire");
    const body: Record<string, unknown> = { from: FROM, reply_to: REPLY, to, subject: e.subject };
    if (e.html) body.html = e.html; else body.text = e.text ?? "";
    const j = await rs(env, "/emails", { method: "POST", body: JSON.stringify(body) });
    return `E-mail « ${String(e.subject).slice(0, 60)} » renvoyé à ${to[0]} (${j.id})`;
}

// ── DNS et Email Routing (toutes zones du compte Cloudflare ; propriétaire seule, écritures après « oui ») ──
export const ZONE_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;
export const DNS_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "SRV", "CAA"] as const;
const zid = async (env: ExtEnv, zone: string): Promise<string> => {
    if (!ZONE_RE.test(zone)) throw new Error("nom de zone invalide");
    const z = (await cf(env, `/zones?name=${encodeURIComponent(zone.toLowerCase())}`))?.[0];
    if (!z?.id) throw new Error("zone introuvable dans ce compte Cloudflare : " + zone);
    return z.id;
};
const dnsLine = (r: any) => `${r.id} · ${r.type} ${r.name}${r.priority != null ? " (prio " + r.priority + ")" : ""} → ${String(r.content).slice(0, 120)}${r.proxied ? " · proxifié" : ""}${r.meta?.email_routing_managed ? " · géré par Email Routing" : ""}`;

export async function cfZones(env: ExtEnv): Promise<string> {
    return ((await cf(env, `/zones?per_page=50&account.id=${env.CLOUDFLARE_ACCOUNT_ID}`)) as any[]).map(z => `${z.name} · ${z.status}`).join("\n") || "aucune zone";
}
export async function cfDnsList(env: ExtEnv, zone: string, type?: string): Promise<string> {
    const q = type && (DNS_TYPES as readonly string[]).includes(type.toUpperCase()) ? `&type=${type.toUpperCase()}` : "";
    return ((await cf(env, `/zones/${await zid(env, zone)}/dns_records?per_page=200${q}`)) as any[]).map(dnsLine).join("\n") || "aucun enregistrement";
}
export async function cfEmailRouting(env: ExtEnv, zone: string): Promise<string> {
    const id = await zid(env, zone), s = await cf(env, `/zones/${id}/email/routing`);
    const rules = ((await cf(env, `/zones/${id}/email/routing/rules`)) as any[]).map(r => `- ${r.enabled ? "actif" : "inactif"} · ${(r.matchers ?? []).map((m: any) => m.value).join(",")} → ${(r.actions ?? []).map((a: any) => (a.value ?? []).join(",")).join(",")}`);
    const c = await cf(env, `/zones/${id}/email/routing/rules/catch_all`).catch(() => null);
    return `Email Routing ${zone} : ${s?.enabled ? "activé" : "désactivé"} (${s?.status ?? "?"})\nRègles :\n${rules.join("\n") || "aucune"}\nCatch-all : ${c ? (c.enabled ? "actif" : "inactif") + " · " + (c.actions ?? []).map((a: any) => a.type + (a.value ? " " + a.value.join(",") : "")).join(",") : "?"}`;
}

export type DnsRec = { zone: string; type: string; name: string; content: string; priority?: number; ttl?: number; proxied?: boolean };
const dnsBody = (o: DnsRec) => ({ type: o.type, name: o.name, content: o.content, ttl: o.ttl ?? 1, ...(o.type === "MX" || o.type === "SRV" ? { priority: o.priority ?? 10 } : {}), ...(["A", "AAAA", "CNAME"].includes(o.type) ? { proxied: !!o.proxied } : {}) });
export async function cfDnsAdd(env: ExtEnv, o: DnsRec): Promise<string> {
    const r = await cf(env, `/zones/${await zid(env, o.zone)}/dns_records`, { method: "POST", body: JSON.stringify(dnsBody(o)) });
    return `Ajouté : ${dnsLine(r)}`;
}
export async function cfDnsUpdate(env: ExtEnv, id: string, o: DnsRec): Promise<string> {
    const r = await cf(env, `/zones/${await zid(env, o.zone)}/dns_records/${id}`, { method: "PUT", body: JSON.stringify(dnsBody(o)) });
    return `Modifié : ${dnsLine(r)}`;
}
export async function cfDnsDelete(env: ExtEnv, zone: string, id: string): Promise<string> {
    const z = await zid(env, zone), r = await cf(env, `/zones/${z}/dns_records/${id}`);
    if (["NS", "SOA"].includes(r.type)) throw new Error("suppression d'un enregistrement NS/SOA refusée");
    await cf(env, `/zones/${z}/dns_records/${id}`, { method: "DELETE" });
    return `Supprimé : ${r.type} ${r.name} → ${String(r.content).slice(0, 80)}`;
}
export async function cfEmailRoutingSet(env: ExtEnv, zone: string, enabled: boolean): Promise<string> {
    await cf(env, `/zones/${await zid(env, zone)}/email/routing/${enabled ? "enable" : "disable"}`, { method: "POST", body: "{}" });
    return `Email Routing ${enabled ? "activé" : "désactivé"} sur ${zone}`;
}
