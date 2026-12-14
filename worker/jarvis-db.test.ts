import { beforeEach, describe, expect, it } from "vitest";
import { dbSchema, queryDb } from "./jarvis-db";
import { fakeWaDb } from "./wa-test-utils";

let db: ReturnType<typeof fakeWaDb>;
beforeEach(async () => {
    db = fakeWaDb();
    await db.prepare("CREATE TABLE t_volunteers (id INTEGER, name TEXT, email TEXT, qr_token TEXT)").run();
    await db.prepare("INSERT INTO t_volunteers VALUES (1, 'Amine', 'a@x.ma', 'SECRET-QR')").run();
});

describe("queryDb", () => {
    it("renvoie les lignes sans colonne sensible", async () => {
        const out = await queryDb(db, "SELECT * FROM t_volunteers");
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
    ])("refuse %s", async sql => {
        await expect(queryDb(db, sql)).rejects.toThrow("protégée");
    });

    it("refuse les écritures et multi-instructions", async () => {
        await expect(queryDb(db, "DELETE FROM t_volunteers")).rejects.toThrow("requête refusée");
        await expect(queryDb(db, "SELECT 1; SELECT 2")).rejects.toThrow("requête refusée");
    });

    it("accepte agrégats et WITH", async () => {
        expect(JSON.parse(await queryDb(db, "SELECT COUNT(*) AS n FROM t_volunteers"))).toEqual([{ n: 1 }]);
        expect(JSON.parse(await queryDb(db, "WITH v AS (SELECT id FROM t_volunteers) SELECT * FROM v"))).toEqual([{ id: 1 }]);
    });

    it("limite à 200 lignes et 6000 caractères", async () => {
        const many = await queryDb(db, "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<300) SELECT i FROM c");
        expect(JSON.parse(many)).toHaveLength(200);
        const big = await queryDb(db, "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<150) SELECT i, printf('%0100d', i) AS pad FROM c");
        expect(big.length).toBeLessThanOrEqual(6000);
        expect(big).toContain("… (tronqué : agrège ou filtre)");
    });
});

describe("dbSchema", () => {
    it("liste les tables autorisées seulement", async () => {
        const out = await dbSchema(db);
        expect(out).toContain("t_volunteers");
        expect(out).not.toContain("wa_state");
        expect(out).not.toContain("jarvis_actions");
        expect(out).not.toContain("sqlite_");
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
