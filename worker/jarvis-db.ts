import type { D1Like } from "./gallery-d1";
import { readOnlySql } from "./superassistant-tools";

// Accès lecture seule du propriétaire à la base D1. Module de sécurité : en cas de doute, on refuse.
export const PROTECTED_TABLES: readonly string[] = [
    "wa_state", "hub_login_tokens", "hub_sessions", "hub_account_tokens", "hub_credentials", "hub_auth_attempts",
    "t_reservation_payment_tokens", "t_qr_tokens", "t_feedback_campaign_recipients", "jarvis_actions",
];
const SENSITIVE = /password|token|secret|session|hash/i;
const GUARD = new RegExp(`\\b(?:${PROTECTED_TABLES.join("|")})\\b|\\bsqlite_\\w+|\\bpragma_\\w+|\\w*(?:password|token|secret|session|hash)\\w*`, "i");
const MAX_ROWS = 200, MAX_CHARS = 6000, CUT = "… (tronqué : agrège ou filtre)";

export function guardSql(sql: unknown): string {
    // Garde sur le texte brut d'abord (commentaires inclus), puis validation lecture seule.
    if (GUARD.test(String(sql ?? ""))) throw new Error("requête refusée : table ou colonne protégée");
    return readOnlySql(sql);
}

export function cleanRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
    return rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !SENSITIVE.test(k))));
}

export async function queryDb(db: D1Like, sql: unknown): Promise<string> {
    const { results } = await db.prepare(guardSql(sql)).all<Record<string, unknown>>();
    const out = JSON.stringify(cleanRows(results.slice(0, MAX_ROWS)));
    return out.length > MAX_CHARS ? out.slice(0, MAX_CHARS - CUT.length - 1) + "\n" + CUT : out;
}

export async function dbSchema(db: D1Like, table?: unknown): Promise<string> {
    if (table === undefined || table === null || table === "") {
        const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<{ name: string }>();
        return results.map(r => r.name).filter(n => !PROTECTED_TABLES.includes(n)).join("\n");
    }
    const t = String(table);
    if (!/^[A-Za-z0-9_]+$/.test(t)) throw new Error("Nom de table invalide");
    const known = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(t).first<{ name: string }>();
    if (!known || PROTECTED_TABLES.includes(known.name.toLowerCase()) || PROTECTED_TABLES.includes(t.toLowerCase())) throw new Error("Table inconnue");
    const { results } = await db.prepare("SELECT name FROM pragma_table_info(?)").bind(t).all<{ name: string }>();
    return `${t}(${results.map(r => r.name).filter(n => !SENSITIVE.test(n)).join(", ")})`;
}
