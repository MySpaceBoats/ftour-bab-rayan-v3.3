import type { D1Like } from "./gallery-d1";
import { readOnlySql } from "./superassistant-tools";

// Accès lecture seule du propriétaire à la base D1. Module de sécurité : en cas de doute, on refuse.
// Toute nouvelle table ou vue contenant des identifiants/secrets doit être ajoutée à cette liste.
// Risques acceptés : t_payments.metadata, t_inventory_locations.metadata, t_volunteer_group_requests.file_base64, t_reservations.reference_code.
// La règle « pas de * » n'est pas étanche (ex. `SELECT 1) JOIN t ON (1` atteint le * de l'enveloppe) : cleanRows est la 2e ligne de défense.
export const PROTECTED_TABLES: readonly string[] = [
    "wa_state", "hub_login_tokens", "hub_sessions", "hub_account_tokens", "hub_credentials", "hub_auth_attempts",
    "t_reservation_payment_tokens", "t_qr_tokens", "t_feedback_campaign_recipients", "jarvis_actions",
    "t_payment_methods_config", "t_audit_logs", "pm_audit",
    "wa_history", "wa_chat_history", "wa_contacts",
];
const SENSITIVE = /password|token|secret|session|hash/i;
export const GUARD = new RegExp(`\\b(?:${PROTECTED_TABLES.join("|")})\\b|\\bsqlite_\\w+|\\bpragma_\\w+|\\w*(?:password|token|secret|session|hash)\\w*`, "i");
const MAX_ROWS = 5000, MAX_CHARS = 100_000, CUT = "… (tronqué : agrège ou filtre)";

export function guardSql(sql: unknown): string {
    // Garde sur le texte brut d'abord (commentaires inclus), puis validation lecture seule.
    if (GUARD.test(String(sql ?? ""))) throw new Error("requête refusée : table ou colonne protégée");
    const q = readOnlySql(sql);
    // Pas de * (renommage positionnel de colonnes sensibles) hors count(*).
    if (q.replace(/count\s*\(\s*\*\s*\)/gi, "").includes("*")) throw new Error("requête refusée : nomme les colonnes (pas de *)");
    return q;
}

export function cleanRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
    return rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !SENSITIVE.test(k))));
}

export async function queryDb(db: D1Like, sql: unknown): Promise<string> {
    const { results } = await db.prepare(`SELECT * FROM (${guardSql(sql)}\n) LIMIT ${MAX_ROWS + 1}`).all<Record<string, unknown>>();
    let out = JSON.stringify(cleanRows(results.slice(0, MAX_ROWS)));
    if (results.length > MAX_ROWS) out += "\n… au moins 1 ligne de plus : agrège ou filtre";
    if (out.length <= MAX_CHARS) return out;
    let cut = out.slice(0, MAX_CHARS - CUT.length - 1);
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
    return cut + "\n" + CUT;
}

export async function dbSchema(db: D1Like, table?: unknown): Promise<string> {
    if (table === undefined || table === null || table === "") {
        const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name").all<{ name: string }>();
        return results.map(r => r.name).filter(n => !PROTECTED_TABLES.includes(n)).join("\n");
    }
    const t = String(table);
    if (!/^[A-Za-z0-9_]+$/.test(t)) throw new Error("Nom de table invalide");
    const known = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(t).first<{ name: string }>();
    if (!known || PROTECTED_TABLES.includes(known.name.toLowerCase()) || PROTECTED_TABLES.includes(t.toLowerCase())) throw new Error("Table inconnue");
    const { results } = await db.prepare("SELECT name FROM pragma_table_info(?)").bind(t).all<{ name: string }>();
    return `${t}(${results.map(r => r.name).filter(n => !SENSITIVE.test(n)).join(", ")})`;
}
