import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type { D1Like, D1Stmt } from "./gallery-d1";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function fakeWaDb(): D1Like {
    const sqlite = new DatabaseSync(":memory:");
    for (const f of ["wa.sql", "pm.sql", "jarvis.sql", "wa-history.sql", "wa-contacts.sql"]) {
        const sql = readFileSync(new URL(`./d1/${f}`, import.meta.url), "utf8");
        sqlite.exec(sql);
        sqlite.exec(sql); // idempotent
    }
    const stmt = (q: string, params: unknown[] = []): D1Stmt => ({
        bind: (...v) => stmt(q, v),
        all: async () => ({ results: sqlite.prepare(q).all(...(params as any[])) as any[] }),
        first: async () => ((sqlite.prepare(q).get(...(params as any[])) as any) ?? null),
        run: async () => sqlite.prepare(q).run(...(params as any[])),
    });
    return { prepare: q => stmt(q), batch: async x => Promise.all(x.map(y => y.run())) };
}
