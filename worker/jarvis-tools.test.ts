import { describe, expect, it, vi } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import * as store from "./wa-store";
import { jarvisTools, READ_ONLY_TOOLS } from "./jarvis-tools";
import { runAgent } from "./agent-loop";
import { disableChat, recordHistory } from "./wa-history";
import { upsertContacts } from "./wa-contacts";

const actor = { phone: "212600000000", name: "Sara", level: "admin" as const };
const NOW = Date.UTC(2026, 11, 14, 10, 0);
const setup = async () => {
    const db = fakeWaDb();
    const x = async (s: string, ...p: unknown[]) => { await db.prepare(s).bind(...p).run(); };
    await x("CREATE TABLE t_ramadan_days (id INTEGER PRIMARY KEY, date TEXT, edition INTEGER)");
    await x("CREATE TABLE donations_v2 (id INTEGER PRIMARY KEY, amount TEXT, status TEXT, created_at TEXT, donor_name TEXT, donor_email TEXT)");
    await x("CREATE TABLE t_restaurant_reservations (id INTEGER PRIMARY KEY, seats_total INTEGER, date TEXT, status TEXT)");
    await x("CREATE TABLE t_volunteers (id INTEGER PRIMARY KEY, day_id INTEGER, name TEXT, status TEXT)");
    for (const t of ["t_orders", "t_terroir_orders", "t_shop_orders"]) await x(`CREATE TABLE ${t} (id INTEGER PRIMARY KEY, total_amount REAL, created_at TEXT, status TEXT)`);
    await x("INSERT INTO t_ramadan_days VALUES (1,'2026-02-18',12),(2,'2026-02-19',12),(3,'2025-03-01',11)");
    await x("INSERT INTO donations_v2 (amount,status,created_at,donor_name,donor_email) VALUES ('100','received','2026-02-18T10:00:00Z','A','a@x'),('50.5','received','2026-02-19T23:00:00Z','B','b@x'),('999','pending','2026-02-18T10:00:00Z','C','c@x'),('7','received','2025-03-01T10:00:00Z','D','d@x')");
    await x("INSERT INTO t_restaurant_reservations VALUES (1,4,'2026-02-18','submitted'),(2,6,'2026-02-19','confirmed'),(3,9,'2025-03-01','submitted'),(4,50,'2026-02-18','cancelled'),(5,70,'2026-02-18','no_show')");
    await x("INSERT INTO t_volunteers VALUES (1,1,'v','registered'),(2,2,'w','registered'),(3,3,'z','registered'),(4,1,'q','cancelled'),(5,1,'r','absent')");
    await x("INSERT INTO t_orders VALUES (1,10,'2026-02-18T09:00:00Z','reserved'),(2,500,'2026-02-18T09:00:00Z','cancelled')");
    await x("INSERT INTO t_terroir_orders VALUES (1,20,'2026-02-19T09:00:00Z','created'),(2,500,'2026-02-19T09:00:00Z','rejected')");
    await x("INSERT INTO t_shop_orders VALUES (1,30,'2025-03-01T09:00:00Z','reserved'),(2,500,'2025-03-01T09:00:00Z','failed')");
    const tools = jarvisTools(db, actor, NOW);
    const t = (n: string) => tools.find(y => y.name === n)!;
    return { db, tools, t };
};
const keys = (v: unknown, out: string[] = []): string[] => {
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); keys(x, out); }
    return out;
};

describe("jarvisTools", () => {
    it("expose exactement les outils attendus", async () => {
        const { tools } = await setup();
        expect(tools.map(x => x.name).sort()).toEqual(["budget_status", "cf_dns_list", "cf_email_routing", "cf_status", "cf_zones", "chiffres", "db_schema", "email_log", "event_add", "events_list", "file_append", "file_read", "file_save", "files_list", "gh_list_files", "gh_list_prs", "gh_list_runs", "gh_read_file", "gh_search_code", "history_recent", "history_search", "kb_repos", "kb_search", "mail_boxes", "mail_folders", "mail_list", "mail_read", "memory_add", "memory_search", "memory_update", "note_add", "notes_list", "propose_action", "query_db", "reminder_add", "reminder_cancel", "reminders_list", "schedule_list", "task_add", "task_done", "tasks_list", "wa_chats", "wa_contacts_search"]);
    });
    it("note_add écrit avec author = actor.name", async () => {
        const { t, db } = await setup();
        await t("note_add").run({ text: "salut" });
        expect(((await db.prepare("SELECT author FROM pm_notes").all()).results as any[])[0].author).toBe("Sara");
    });
    it("reminder_add stocke l'instant Casablanca", async () => {
        const { t, db } = await setup();
        await t("reminder_add").run({ text: "x", due: "2026-12-20T18:00" });
        const rows = (await t("reminders_list").run({})) as any[];
        expect(rows).toHaveLength(1);
        expect(rows[0].due_at).toBeTruthy();
        const raw = (await db.prepare("SELECT due_at FROM pm_reminders").all()).results as any[];
        expect(raw[0].due_at).toBe(Date.UTC(2026, 11, 20, 17, 0));
    });
    it("reminder_add date invalide : erreur lisible", async () => {
        const { t } = await setup();
        await expect(t("reminder_add").run({ text: "x", due: "demain" })).rejects.toThrow("Date invalide, format AAAA-MM-JJTHH:mm");
    });
    it("chiffres dons : seulement received", async () => {
        const { t } = await setup();
        expect(await t("chiffres").run({ domaine: "dons" })).toMatchObject({ count: 3, total_mad: 157.5 });
        expect(await t("chiffres").run({ domaine: "dons", edition: 12 })).toMatchObject({ count: 2, total_mad: 150.5 });
    });
    it("chiffres autres domaines par édition", async () => {
        const { t } = await setup();
        expect(await t("chiffres").run({ domaine: "reservations", edition: 12 })).toMatchObject({ count: 2, seats_total: 10 });
        expect(await t("chiffres").run({ domaine: "benevoles", edition: 12 })).toMatchObject({ count: 2 });
        expect(await t("chiffres").run({ domaine: "commandes", edition: 12 })).toMatchObject({ count: 2, total_mad: 30 });
        expect(await t("chiffres").run({ domaine: "commandes" })).toMatchObject({ count: 3, total_mad: 60 });
    });
    it("chiffres : aucune clé name/email/phone", async () => {
        const { t } = await setup();
        for (const domaine of ["dons", "reservations", "benevoles", "commandes"]) {
            const k = keys(JSON.parse(JSON.stringify(await t("chiffres").run({ domaine }))));
            for (const bad of ["name", "email", "phone"]) expect(k).not.toContain(bad);
        }
    });
    it("chiffres domaine inconnu : erreur", async () => {
        const { t } = await setup();
        await expect(t("chiffres").run({ domaine: "inconnu" })).rejects.toThrow();
    });
    it("chiffres exclut no_show et absent", async () => {
        const { t } = await setup();
        expect(await t("chiffres").run({ domaine: "reservations", edition: 12 })).toMatchObject({ count: 2, seats_total: 10 });
        expect(await t("chiffres").run({ domaine: "benevoles", edition: 12 })).toMatchObject({ count: 2 });
        expect(await t("chiffres").run({ domaine: "benevoles" })).toMatchObject({ count: 3 });
    });
    it("task_add / tasks_list / task_done heureux", async () => {
        const { t } = await setup();
        const { id } = (await t("task_add").run({ title: "x", due: "2026-12-20T18:00" })) as any;
        expect(((await t("tasks_list").run({ status: "open" })) as any[])).toHaveLength(1);
        expect(await t("task_done").run({ id })).toEqual({ ok: true });
        expect(((await t("tasks_list").run({ status: "open" })) as any[])).toHaveLength(0);
        expect(((await t("tasks_list").run({ status: "bogus" })) as any[])).toHaveLength(1);
        expect(((await t("tasks_list").run({ status: "done", limit: -5 })) as any[])).toHaveLength(1);
    });
    it("task_done : id inexistant ou non numérique", async () => {
        const { t } = await setup();
        await expect(t("task_done").run({ id: 999 })).rejects.toThrow("Tâche introuvable");
        await expect(t("task_done").run({ id: "abc" })).rejects.toThrow("Tâche introuvable");
    });
    it("events_list heureux", async () => {
        const { t } = await setup();
        await t("event_add").run({ title: "iftar", starts: "2026-12-20T18:00" });
        expect(((await t("events_list").run({})) as any[])).toHaveLength(1);
    });
    it("reminder_cancel : heureux, déjà annulé, inexistant, non numérique", async () => {
        const { t } = await setup();
        const { id } = (await t("reminder_add").run({ text: "x", due: "2026-12-20T18:00" })) as any;
        expect(await t("reminder_cancel").run({ id })).toEqual({ ok: true });
        await expect(t("reminder_cancel").run({ id })).rejects.toThrow("Rappel introuvable ou déjà traité");
        await expect(t("reminder_cancel").run({ id: 999 })).rejects.toThrow("Rappel introuvable ou déjà traité");
        await expect(t("reminder_cancel").run({ id: "abc" })).rejects.toThrow("Rappel introuvable ou déjà traité");
    });
    it("reminders_list : pending par défaut", async () => {
        const { t } = await setup();
        const { id } = (await t("reminder_add").run({ text: "a", due: "2026-12-20T18:00" })) as any;
        await t("reminder_add").run({ text: "b", due: "2026-12-21T18:00" });
        await t("reminder_cancel").run({ id });
        const rows = (await t("reminders_list").run({})) as any[];
        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe("pending");
    });
    it("limit négatif ou nul est borné à au moins 1", async () => {
        const { t } = await setup();
        await t("note_add").run({ text: "a" });
        await t("note_add").run({ text: "b" });
        expect(((await t("notes_list").run({ limit: -5 })) as any[])).toHaveLength(1);
        expect(((await t("notes_list").run({ limit: 0 })) as any[]).length).toBe(2);
    });
    it("propose_action crée une ligne pending sans rien exécuter", async () => {
        const { t, db } = await setup();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN capacity INTEGER").run();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN day_number INTEGER").run();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN updated_at TEXT").run();
        await db.prepare("UPDATE t_ramadan_days SET capacity=100, day_number=id").run();
        await store.setGroup(db, "120363@g.us", "Equipe");
        const out = String(await t("propose_action").run({ kind: "day_set_capacity", payload: { day_number: 1, edition: 12, capacity: 5 } }));
        expect(out).toContain("Proposition #1 enregistrée et déjà annoncée");
        expect(out).toContain("Ne reformule pas");
        expect(out).not.toContain("en attente de confirmation");
        const r = await db.prepare("SELECT status, author_phone, author_level, kind FROM jarvis_actions").first<any>();
        expect(r).toEqual({ status: "pending", author_phone: actor.phone, author_level: "admin", kind: "day_set_capacity" });
        expect(((await db.prepare("SELECT capacity FROM t_ramadan_days WHERE id=1").first()) as any).capacity).toBe(100);
    });
    it("propose_action enfile le résumé canonique du serveur dans le groupe", async () => {
        const { t, db } = await setup();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN capacity INTEGER").run();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN day_number INTEGER").run();
        await db.prepare("UPDATE t_ramadan_days SET capacity=100, day_number=id").run();
        await store.setGroup(db, "120363@g.us", "Equipe");
        await t("propose_action").run({ kind: "day_set_capacity", payload: { day_number: 1, edition: 12, capacity: 5 } });
        const q = (await db.prepare("SELECT group_jid, text FROM wa_outbox").all<any>()).results;
        expect(q).toEqual([{ group_jid: "120363@g.us", text: "Proposition #1 : Fixer la capacité du jour 1 (édition 12, 2026-02-18) à 5 — répondez « #mrjar oui 1 » ou « #mrjar non 1 » dans 10 minutes." }]);
    });
    it("propose_action: pas de groupe => modèle prié d'annoncer, rien en outbox", async () => {
        const { t, db } = await setup();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN capacity INTEGER").run();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN day_number INTEGER").run();
        await db.prepare("UPDATE t_ramadan_days SET capacity=100, day_number=id").run();
        const out = String(await t("propose_action").run({ kind: "day_set_capacity", payload: { day_number: 1, edition: 12, capacity: 5 } }));
        expect(out).toContain("NON annoncée");
        expect(((await db.prepare("SELECT COUNT(*) AS n FROM wa_outbox").first()) as any).n).toBe(0);
    });
    it("propose_action invalide: erreur au modèle, aucune ligne", async () => {
        const { t, db } = await setup();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN day_number INTEGER").run();
        await db.prepare("ALTER TABLE t_ramadan_days ADD COLUMN capacity INTEGER").run();
        await expect(t("propose_action").run({ kind: "rm_rf", payload: {} })).rejects.toThrow(/action inconnue/);
        await expect(t("propose_action").run({ kind: "day_set_open", payload: { day_number: 999, open: true } })).rejects.toThrow(/jour/);
        expect(((await db.prepare("SELECT COUNT(*) AS n FROM jarvis_actions").first()) as any).n).toBe(0);
    });
    it("admin: 43 outils, écritures comprises", async () => {
        const { tools } = await setup();
        expect(tools.map(t => t.name).sort()).toEqual(["budget_status", "cf_dns_list", "cf_email_routing", "cf_status", "cf_zones", "chiffres", "db_schema", "email_log", "event_add", "events_list", "file_append", "file_read", "file_save", "files_list", "gh_list_files", "gh_list_prs", "gh_list_runs", "gh_read_file", "gh_search_code", "history_recent", "history_search", "kb_repos", "kb_search", "mail_boxes", "mail_folders", "mail_list", "mail_read", "memory_add", "memory_search", "memory_update", "note_add", "notes_list", "propose_action", "query_db", "reminder_add", "reminder_cancel", "reminders_list", "schedule_list", "task_add", "task_done", "tasks_list", "wa_chats", "wa_contacts_search"]);
    });
    it("query_db et db_schema : admin seulement", async () => {
        const { t, db } = await setup();
        expect(READ_ONLY_TOOLS).not.toContain("query_db");
        expect(READ_ONLY_TOOLS).not.toContain("db_schema");
        const names = jarvisTools(db, { ...actor, level: "member" }, NOW).map(x => x.name);
        expect(names).not.toContain("query_db");
        expect(names).not.toContain("db_schema");
        expect(JSON.parse((await t("query_db").run({ sql: "SELECT COUNT(*) AS n FROM t_volunteers" })) as string)).toEqual([{ n: 5 }]);
        await expect(t("query_db").run({ sql: "SELECT * FROM wa_state" })).rejects.toThrow();
        expect(await t("db_schema").run({})).toContain("donations_v2");
    });
    it("member: seulement les lectures, aucun outil d'écriture", async () => {
        const { db } = await setup();
        const names = jarvisTools(db, { ...actor, level: "member" }, NOW).map(t => t.name).sort();
        expect(names).toEqual([...READ_ONLY_TOOLS].sort());
        expect(READ_ONLY_TOOLS).toContain("history_recent");
        expect(READ_ONLY_TOOLS).toContain("history_search");
        expect(names).toEqual(["chiffres", "events_list", "history_recent", "history_search", "notes_list", "reminders_list", "tasks_list"]);
        for (const w of ["note_add", "task_add", "task_done", "event_add", "reminder_add", "reminder_cancel", "propose_action"]) expect(names).not.toContain(w);
    });
    it("member: un appel d'écriture par le modèle échoue comme outil inconnu, aucune ligne créée", async () => {
        const { db } = await setup();
        const calls = [
            { id: "a", function: { name: "propose_action", arguments: JSON.stringify({ kind: "day_set_open", payload: { day_number: 1, open: true } }) } },
            { id: "b", function: { name: "note_add", arguments: JSON.stringify({ text: "x" }) } },
        ];
        const f = vi.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "", tool_calls: calls } }] }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }));
        vi.stubGlobal("fetch", f);
        try {
            const ps = [{ name: "p", url: "http://x", key: "k", extra: {}, models: ["m"] }];
            expect(await runAgent(ps, "sys", [{ role: "user", content: "go" }], jarvisTools(db, { ...actor, level: "member" }, NOW))).toBe("ok");
            const second = JSON.parse((f.mock.calls[1][1] as any).body).messages.filter((m: any) => m.role === "tool");
            expect(second.map((m: any) => m.content)).toEqual(["erreur : outil inconnu", "erreur : outil inconnu"]);
        } finally { vi.unstubAllGlobals(); }
        expect(((await db.prepare("SELECT COUNT(*) AS n FROM jarvis_actions").first()) as any).n).toBe(0);
        expect(((await db.prepare("SELECT COUNT(*) AS n FROM pm_notes").first()) as any).n).toBe(0);
    });
});

describe("outils d'historique", () => {
    const G = "120363@g.us", OTHER = "999@g.us";
    const rec = (db: any, id: string, chat: string, text: string, phone = "212600000001", name = "Ali") =>
        recordHistory(db, { id, chat, phone, name, text, ts: NOW - 1000 }, NOW);
    const mk = (db: any, chat?: string, level: "admin" | "member" = "member") =>
        jarvisTools(db, { ...actor, level }, NOW, chat).find(t => t.name === "history_recent")!;
    const search = (db: any, chat?: string) => jarvisTools(db, { ...actor, level: "member" }, NOW, chat).find(t => t.name === "history_search")!;

    it("chat jamais vu : lisible par défaut (vide)", async () => {
        const db = fakeWaDb();
        expect(await mk(db, G).run({})).toBe("Aucun message trouvé.");
        expect(await search(db, G).run({ query: "x" })).toBe("Aucun message trouvé.");
    });
    it("opt-out : refus des deux outils", async () => {
        const db = fakeWaDb();
        await rec(db, "a", G, "dattes");
        await disableChat(db, G, NOW);
        expect(await mk(db, G).run({})).toBe("Historique désactivé pour cette conversation.");
        expect(await search(db, G).run({ query: "dattes" })).toBe("Historique désactivé pour cette conversation.");
    });
    it("sans chat : message distinct", async () => {
        const db = fakeWaDb();
        await rec(db, "a", G, "dattes");
        expect(await mk(db).run({})).toBe("Aucune conversation précisée : l'historique n'est lisible que depuis une conversation WhatsApp.");
        expect(await search(db).run({ query: "dattes" })).toBe("Aucune conversation précisée : l'historique n'est lisible que depuis une conversation WhatsApp.");
    });
    it("limité au chat courant, format [date] Nom: texte, paramètre chat ignoré", async () => {
        const db = fakeWaDb();
        await rec(db, "a", G, "achète des dattes");
        await rec(db, "b", OTHER, "secret ailleurs");
        const out = String(await mk(db, G).run({}));
        expect(out).toMatch(/^\[.+\] Ali: achète des dattes$/);
        expect(out).not.toContain("secret");
        expect(String(await mk(db, OTHER).run({ chat: G }))).toBe(String(await mk(db, OTHER).run({})));
        expect(String(await mk(db, OTHER).run({ chat: G }))).toContain("secret");
        expect(String(await mk(db, OTHER).run({ chat: G }))).not.toContain("dattes");
        expect(String(await search(db, G).run({ query: "dattes" }))).toContain("dattes");
        expect(await search(db, G).run({ query: "secret" })).toBe("Aucun message trouvé.");
    });
    it("résultat vide", async () => {
        const db = fakeWaDb();
        expect(await mk(db, G).run({})).toBe("Aucun message trouvé.");
    });
    it("chat privé @lid", async () => {
        const db = fakeWaDb();
        await rec(db, "a", "99999@lid", "bonjour privé", "");
        expect(String(await mk(db, "99999@lid").run({}))).toContain("bonjour privé");
    });
    it("since invalide : rejette", async () => {
        const db = fakeWaDb();
        await expect(search(db, G).run({ query: "a", since: "hier" })).rejects.toThrow(/Date invalide/);
        await expect(search(db, G).run({ query: "a", until: "n'importe quoi" })).rejects.toThrow(/Date invalide/);
    });
    it("le schéma n'expose pas de paramètre chat", async () => {
        const db = fakeWaDb();
        for (const t of jarvisTools(db, { ...actor, level: "member" }, NOW, G).filter(t => t.name.startsWith("history_")))
            expect(Object.keys((t.parameters as any).properties)).not.toContain("chat");
    });
});

describe("outils propriétaire : contacts et lecture inter-conversations", () => {
    const A = "111@s.whatsapp.net", B = "222@s.whatsapp.net", G = "g1@g.us";
    const seed = async () => {
        const db = fakeWaDb();
        await upsertContacts(db, [{ jid: A, name: "Karim Alami", phone: "212611111111" }, { jid: B, name: "Karim Bennis", phone: "212622222222" }, { jid: G, name: "Équipe", kind: "group" }], NOW);
        await recordHistory(db, { id: "1", chat: A, phone: "212611111111", name: "Karim", text: "secret de Karim", ts: NOW - 1000 }, NOW);
        await recordHistory(db, { id: "2", chat: G, phone: "212600000001", name: "Ali", text: "message du groupe", ts: NOW - 500 }, NOW);
        return db;
    };
    const tool = (db: any, name: string, level: "admin" | "member", chat?: string) => jarvisTools(db, { ...actor, level }, NOW, chat).find(t => t.name === name)!;
    it("membre : outils absents et paramètre chat ignoré", async () => {
        const db = await seed();
        const names = jarvisTools(db, { ...actor, level: "member" }, NOW, G).map(t => t.name);
        expect(names).not.toContain("wa_chats");
        expect(names).not.toContain("wa_contacts_search");
        const out = String(await tool(db, "history_recent", "member", G).run({ chat: A }));
        expect(out).toContain("message du groupe");
        expect(out).not.toContain("secret");
        expect(String(await tool(db, "history_search", "member", G).run({ query: "secret", chat: A }))).toBe("Aucun message trouvé.");
    });
    it("admin lit un autre chat par jid et par nom (sans chat courant)", async () => {
        const db = await seed();
        expect(String(await tool(db, "history_recent", "admin", G).run({ chat: A }))).toContain("secret de Karim");
        expect(String(await tool(db, "history_recent", "admin").run({ chat: "Alami" }))).toContain("secret de Karim");
        expect(String(await tool(db, "history_search", "admin").run({ query: "secret", chat: "212611111111" }))).toContain("secret de Karim");
    });
    it("nom ambigu ou inconnu : erreur avec candidats", async () => {
        const db = await seed();
        await expect(tool(db, "history_recent", "admin").run({ chat: "Karim" })).rejects.toThrow(/Karim Alami \(111@s.whatsapp.net\).*Karim Bennis/);
        await expect(tool(db, "history_recent", "admin").run({ chat: "Zorro" })).rejects.toThrow(/Aucun contact/);
    });
    it("opt-out du chat ciblé respecté", async () => {
        const db = await seed();
        await disableChat(db, A, NOW);
        expect(await tool(db, "history_recent", "admin", G).run({ chat: A })).toBe("Historique désactivé pour cette conversation.");
        expect(await tool(db, "history_search", "admin", G).run({ query: "x", chat: "Alami" })).toBe("Historique désactivé pour cette conversation.");
    });
    it("wa_contacts_search et wa_chats : lignes sans texte de message", async () => {
        const db = await seed();
        const r = String(await tool(db, "wa_contacts_search", "admin").run({ query: "karim" }));
        expect(r).toContain("Karim Alami · 111@s.whatsapp.net · 212611111111");
        const c = String(await tool(db, "wa_chats", "admin").run({}));
        expect(c).toContain("Karim Alami · 111@s.whatsapp.net · 1 messages");
        expect(c).toContain("Équipe · g1@g.us");
        expect(c).not.toContain("secret");
    });
});

describe("wa_contacts_search sans query", () => {
    const tool = (db: any, name: string, level: "admin" | "member") => jarvisTools(db, { phone: "212600000000", name: "Sara", level }, NOW).find(t => t.name === name)!;
    it("liste les contacts récents d'abord, limite plafonnée à 50", async () => {
        const db = fakeWaDb();
        for (let i = 0; i < 60; i++) await upsertContacts(db, [{ jid: `${i}@s.whatsapp.net`, name: `C${i}`, phone: `2126${String(i).padStart(8, "0")}` }], NOW + i);
        const dflt = String(await tool(db, "wa_contacts_search", "admin").run({})).split("\n");
        expect(dflt).toHaveLength(30);
        expect(dflt[0]).toBe("C59 · 59@s.whatsapp.net · 212600000059");
        expect(String(await tool(db, "wa_contacts_search", "admin").run({ query: "  ", limit: 999 })).split("\n")).toHaveLength(50);
        expect(String(await tool(db, "wa_contacts_search", "admin").run({ limit: 3 })).split("\n")).toHaveLength(3);
    });
    it("annuaire vide et invisible aux membres", async () => {
        const db = fakeWaDb();
        expect(await tool(db, "wa_contacts_search", "admin").run({})).toBe("Aucun contact trouvé.");
        expect(jarvisTools(db, { phone: "1", name: "m", level: "member" }, NOW).map(t => t.name)).not.toContain("wa_contacts_search");
    });
});

describe("propose_action wa_send : self-chat seulement", () => {
    const TO = "212633333333@s.whatsapp.net";
    const prep = async (self?: boolean, chat = "212600000000@s.whatsapp.net") => {
        const { db } = await setup();
        await store.setGroup(db, "120363@g.us", "Equipe");
        await upsertContacts(db, [{ jid: TO, name: "Amina" }], NOW);
        const tools = jarvisTools(db, { ...actor, ...(self === undefined ? {} : { self }) }, NOW, chat);
        return { db, run: (p: any) => tools.find(y => y.name === "propose_action")!.run(p) };
    };
    const P = { kind: "wa_send", payload: { to: TO, text: "Secret" } };
    const n = async (db: any) => ((await db.prepare("SELECT COUNT(*) AS n FROM jarvis_actions").first()) as any).n;
    it("refusé depuis un groupe ou un DM non self (self absent ou false), rien en file", async () => {
        for (const self of [undefined, false]) {
            const { db, run } = await prep(self, "120363@g.us");
            await expect(run(P)).rejects.toThrow("Envoi possible seulement depuis ta conversation avec toi-même");
            expect(await n(db)).toBe(0);
            expect(((await db.prepare("SELECT COUNT(*) AS n FROM wa_outbox").first()) as any).n).toBe(0);
        }
    });
    it("refusé si kind n'est pas une chaîne (tableau) hors self-chat", async () => {
        const { db, run } = await prep(false, "120363@g.us");
        await expect(run({ ...P, kind: ["wa_send"] })).rejects.toThrow("Envoi possible seulement depuis ta conversation avec toi-même");
        expect(await n(db)).toBe(0);
    });
    it("accepté depuis le self-chat ; annonce dans le self-chat, jamais dans le groupe", async () => {
        const { db, run } = await prep(true);
        await run(P);
        expect(await n(db)).toBe(1);
        const q = (await db.prepare("SELECT group_jid, text FROM wa_outbox").all<any>()).results;
        expect(q).toHaveLength(1);
        expect(q[0].group_jid).toBe("212600000000@s.whatsapp.net");
        expect(q[0].text).toContain("Secret");
    });
});

describe("outils GitHub en lecture", () => {
    it("exposés aux admins avec repo, absents pour un membre", async () => {
        const db = fakeWaDb();
        const admin = jarvisTools(db, { name: "A", phone: "1", level: "admin" } as any, 0, undefined, { GITHUB_OWNERS: "MySpaceBoats", GITHUB_REPO: "MySpaceBoats/x" } as any).map(t => t.name);
        expect(admin).toEqual(expect.arrayContaining(["gh_list_files", "gh_read_file", "gh_search_code", "gh_list_prs"]));
        const member = jarvisTools(db, { name: "M", phone: "2", level: "member" } as any, 0).map(t => t.name);
        expect(member.some(n => n.startsWith("gh_"))).toBe(false);
    });
});

describe("sh_check : commandes autorisées sans confirmation", () => {
    it("accepte tests et lecture, refuse chaînage, redirection, substitution et chemins système", async () => {
        const { shCheckAllowed } = await import("./jarvis-tools");
        for (const ok of ["pnpm test", "pnpm install --frozen-lockfile", "pnpm exec vitest run worker/jarvis.test.ts", "npx tsc --noEmit", "git log --oneline -5", "grep -rn kb_search worker", "cat worker/jarvis.ts"])
            expect(shCheckAllowed(ok), ok).toBe(true);
        for (const no of ["pnpm test; rm -rf /", "pnpm test && curl x", "cat a | sh", "echo $(id)", "cat `id`", "ls > out", "cat /etc/passwd", "cat ../x", "rm -rf x", "git push origin main", "pnpm install", "curl https://x", "pnpm test\nid", "", 42])
            expect(shCheckAllowed(no), String(no)).toBe(false);
    });
});
