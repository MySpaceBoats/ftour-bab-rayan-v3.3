import { describe, expect, it } from "vitest";
import { dueLabel, fmtDateTime, toLocalInput } from "./pm-format";

// 2026-03-10T12:00Z = 12:00 à Casablanca (UTC+1 hors DST, +0 en Ramadan: on reste sur des heures relatives)
const NOW = Date.UTC(2026, 6, 10, 12, 0); // juillet: UTC+1

describe("dueLabel", () => {
    it("sans échéance", () => expect(dueLabel(null, NOW)).toBe("sans échéance"));
    it("en retard", () => expect(dueLabel(NOW - 3600_000, NOW)).toBe("en retard"));
    it("aujourd'hui avec l'heure", () => {
        const l = dueLabel(NOW + 3600_000, NOW);
        expect(l).toContain("aujourd'hui");
        expect(l).toMatch(/\d{2}:\d{2}$/);
    });
    it("un autre jour: date formatée", () => {
        const l = dueLabel(NOW + 3 * 86_400_000, NOW);
        expect(l).not.toContain("aujourd'hui");
        expect(l).not.toBe("en retard");
    });
});

describe("toLocalInput / fmtDateTime", () => {
    it("toLocalInput donne l'heure du Maroc", () => {
        expect(toLocalInput(Date.UTC(2026, 6, 10, 12, 0))).toMatch(/^2026-07-10T1[23]:00$/);
    });
    it("fmtDateTime renvoie une chaîne non vide", () => expect(fmtDateTime(NOW).length).toBeGreaterThan(0));
});
