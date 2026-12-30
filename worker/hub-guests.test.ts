import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { eligibleVolunteerSql } from "./hub-d1";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

describe("community guest list", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE t_volunteers (email TEXT, status TEXT, created_at TEXT); CREATE TABLE t_ramadan_days (edition INTEGER, date TEXT); CREATE TABLE hub_guests (email TEXT PRIMARY KEY); INSERT INTO hub_guests VALUES ('invite@example.org');");
  const ok = (email: string) => (db.prepare(`SELECT ${eligibleVolunteerSql("?")} AS ok`).get(email) as { ok: number }).ok;

  it("lets a guest in and keeps others out", () => {
    expect(ok("invite@example.org")).toBe(1);
    expect(ok("inconnu@example.org")).toBe(0);
  });

  it("still lets a confirmed Ramadan volunteer in", () => {
    db.exec("INSERT INTO t_ramadan_days VALUES (13,'2027-02-08'),(13,'2027-03-10'); INSERT INTO t_volunteers VALUES ('V@example.org','confirmed','2027-02-20');");
    expect(ok("v@example.org")).toBe(1);
  });
});
