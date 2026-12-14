import { getStoredSession } from "@/_core/authSession";

// ponytail: même origine que tRPC (VITE_API_URL ou /api/trpc), comme AdminWhatsapp.
const ENDPOINT = (import.meta.env.VITE_API_URL || "/api/trpc").replace(/\/api\/trpc\/?$/, "") + "/api/pm-admin";

export type PmNote = { id: number; text: string; author: string; created_at: number };
export type PmTask = { id: number; title: string; assignee: string; due_at: number | null; status: "open" | "done"; created_at: number };
export type PmEvent = { id: number; title: string; starts_at: number; ends_at: number | null; notes: string; created_at: number };
export type PmReminder = { id: number; text: string; due_at: number; status: "pending" | "sent" | "cancelled"; created_at: number; sent_at: number | null };
export type PmData = { notes: PmNote[]; tasks: PmTask[]; events: PmEvent[]; reminders: PmReminder[] };

export async function pmCall(method: "GET" | "POST", body?: unknown): Promise<any> {
    const res = await fetch(ENDPOINT, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getStoredSession()?.accessToken ?? ""}` },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.error ?? `Erreur ${res.status}`), { status: res.status });
    return data;
}
