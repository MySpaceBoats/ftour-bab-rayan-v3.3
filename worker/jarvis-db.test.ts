import { beforeEach, describe, expect, it } from "vitest";
import { cleanRows, dbSchema, queryDb } from "./jarvis-db";
import { fakeWaDb } from "./wa-test-utils";

let db: ReturnType<typeof fakeWaDb>;
beforeEach(async () => {
    db = fakeWaDb();
    await db.prepare("CREATE TABLE t_volunteers (id INTEGER, name TEXT, email TEXT, qr_token TEXT)").run();
    await db.prepare("INSERT INTO t_volunteers VALUES (1, 'Amine', 'a@x.ma', 'SECRET-QR')").run();
});

describe("queryDb", () => {
    it("renvoie les lignes sans colonne sensible", async () => {
        const out = await queryDb(db, "SELECT id, name, email FROM t_volunteers");
        expect(JSON.parse(out)).toEqual([{ id: 1, name: "Amine", email: "a@x.ma" }]);
        expect(out).not.toContain("SECRET-QR");
    });

    it.each([
        "SELECT * FROM wa_state",
        'select * from "wa_state"',
        "SELECT session AS x FROM wa_state",
        "SELECT * FROM (SELECT * FROM jarvis_actions)",
        "SELECT qr_token AS q FROM t_volunteers",
        "SELECT name FROM sqlite_master",
        "SELECT * FROM pragma_table_info('t_volunteers')",
        "/* wa_state */ SELECT 1",
        "SELECT * FROM hub_credentials",
        "SELECT * FROM hub_auth_attempts",
        "SELECT password_hash FROM hub_credentials",
        "SELECT * FROM t_payment_methods_config",
        "SELECT id FROM t_audit_logs",
        "SELECT id FROM pm_audit",
        "SELECT id FROM wa_history",
        "SELECT id FROM wa_chat_history",
        "SELECT jid FROM wa_contacts",
    ])("refuse %s", async sql => {
        await expect(queryDb(db, sql)).rejects.toThrow("protégée");
    });

    it.each([
        "WITH v(a,b,c,d) AS (SELECT * FROM t_volunteers) SELECT * FROM v",
        "SELECT 0 a,0 b,0 c,0 d WHERE 0 UNION ALL SELECT * FROM t_volunteers",
        "SELECT * FROM t_volunteers",
        "SELECT v.* FROM t_volunteers v",
        "SELECT id*2 FROM t_volunteers",
    ])("refuse * hors count(*) : %s", async sql => {
        await expect(queryDb(db, sql)).rejects.toThrow("nomme les colonnes (pas de *)");
    });

    it("cleanRows retire les clés sensibles", () => {
        expect(cleanRows([{ id: 1, qr_token: "x", Password: "y", a_hash: 1 }])).toEqual([{ id: 1 }]);
    });

    it("refuse les écritures et multi-instructions", async () => {
        await expect(queryDb(db, "DELETE FROM t_volunteers")).rejects.toThrow("une seule instruction SELECT");
        await expect(queryDb(db, "SELECT 1; SELECT 2")).rejects.toThrow("une seule instruction SELECT");
    });

    it("accepte agrégats et WITH", async () => {
        expect(JSON.parse(await queryDb(db, "SELECT COUNT(*) AS n FROM t_volunteers"))).toEqual([{ n: 1 }]);
        expect(JSON.parse(await queryDb(db, "WITH v AS (SELECT id FROM t_volunteers) SELECT id FROM v"))).toEqual([{ id: 1 }]);
    });

    it("limite à 5000 lignes et 100000 caractères", async () => {
        const many = await queryDb(db, "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<6000) SELECT i FROM c");
        const [arr, note] = many.split("\n");
        expect(JSON.parse(arr)).toHaveLength(5000);
        expect(note).toBe("… au moins 1 ligne de plus : agrège ou filtre");
        const big = await queryDb(db, "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<1500) SELECT i, printf('%0100d', i) AS pad FROM c");
        expect(big.length).toBeLessThanOrEqual(100000);
        expect(big).toContain("… (tronqué : agrège ou filtre)");
    });
});

describe("enveloppe LIMIT", () => {
    beforeEach(async () => {
        await db.prepare("DELETE FROM t_volunteers").run();
        await db.prepare("WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<5002) INSERT INTO t_volunteers (id, name) SELECT i, 'n' FROM c").run();
    });
    it.each(["SELECT id FROM t_volunteers) --", "SELECT id FROM t_volunteers) LIMIT 100000 --"])("plafonne malgré %s", async sql => {
        const seen: string[] = [];
        const spy = { ...db, prepare: (q: string) => { seen.push(q); return db.prepare(q); } };
        let out: string | undefined;
        try { out = await queryDb(spy as typeof db, sql); } catch { /* refus sûr accepté */ }
        if (out !== undefined) {
            const [arr, note] = out.split("\n");
            expect(JSON.parse(arr).length).toBeLessThanOrEqual(5000);
            expect(note).toContain("au moins 1 ligne de plus");
        }
        for (const q of seen) expect(q).toMatch(/\n\) LIMIT 5001$/);
    });
    it("accepte un commentaire final légitime", async () => {
        expect(JSON.parse(await queryDb(db, "SELECT 1 AS n --"))).toEqual([{ n: 1 }]);
    });
    it("tronque sans surrogate orphelin", async () => {
        await db.prepare("DELETE FROM t_volunteers").run();
        await db.prepare("INSERT INTO t_volunteers (id, name) VALUES (1, ?)").bind("a".repeat(5900) + "😀".repeat(40)).run();
        for (let k = 0; k < 4; k++) {
            const out = await queryDb(db, `SELECT substr(name, ${k + 1}) AS name FROM t_volunteers`);
            expect(out).not.toMatch(/[\ud800-\udbff]\n/);
        }
    });
});

describe("dbSchema", () => {
    it("liste les tables autorisées seulement", async () => {
        const out = await dbSchema(db);
        expect(out).toContain("t_volunteers");
        expect(out).not.toContain("wa_state");
        expect(out).not.toContain("jarvis_actions");
        expect(out).not.toContain("sqlite_");
        expect(out).not.toContain("pm_audit");
        expect(out).not.toContain("wa_history");
        expect(out).not.toContain("wa_chat_history");
        expect(out).not.toContain("_cf_");
    });
    it("masque les tables _cf_", async () => {
        await db.prepare("CREATE TABLE _cf_KV (k TEXT)").run();
        expect(await dbSchema(db)).not.toContain("_cf_");
    });
    it("décrit une table sans colonnes sensibles", async () => {
        expect(await dbSchema(db, "t_volunteers")).toBe("t_volunteers(id, name, email)");
    });
    it("refuse tables protégées, inconnues, noms invalides", async () => {
        await expect(dbSchema(db, "wa_state")).rejects.toThrow("Table inconnue");
        await expect(dbSchema(db, "nope")).rejects.toThrow("Table inconnue");
        await expect(dbSchema(db, "x; DROP")).rejects.toThrow("Nom de table invalide");
    });
});
