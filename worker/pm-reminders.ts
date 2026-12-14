import type { D1Like } from "./gallery-d1";
import { enqueue, getGroup } from "./wa-store";

const BATCH = 20;

/** Queue due reminders to the WhatsApp group. Returns how many were queued. */
export async function sendDueReminders(db: D1Like, now: number): Promise<number> {
    const group = await getGroup(db);
    if (!group) return 0;
    const due = (
        await db
            .prepare("SELECT id, text FROM pm_reminders WHERE status='pending' AND due_at<=? ORDER BY due_at, id LIMIT ?")
            .bind(now, BATCH)
            .all<{ id: number; text: string }>()
    ).results;
    let n = 0;
    for (const r of due) {
        // Atomic claim: only the run that flips pending -> sent enqueues.
        const won = await db
            .prepare("UPDATE pm_reminders SET status='sent', sent_at=? WHERE id=? AND status='pending' RETURNING id")
            .bind(now, r.id)
            .first<{ id: number }>();
        if (!won) continue;
        await enqueue(db, group.jid, `Rappel : ${r.text}`, now);
        n++;
    }
    return n;
}
