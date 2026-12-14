import { describe, expect, it } from "vitest";
import { casablancaToMs, formatCasablanca, msToLocalInput } from "./pm-time";

describe("pm-time", () => {
    it("converts winter wall time (UTC+1)", () => {
        expect(casablancaToMs("2026-12-20T18:00")).toBe(Date.UTC(2026, 11, 20, 17, 0));
    });

    it("converts Ramadan wall time (UTC+0)", () => {
        expect(casablancaToMs("2027-02-15T18:00")).toBe(Date.UTC(2027, 1, 15, 18, 0));
    });

    it("rejects invalid input", () => {
        expect(casablancaToMs("pas une date")).toBeNull();
        expect(casablancaToMs("2026-13-40T99:00")).toBeNull();
        expect(casablancaToMs("2026-02-30T10:00")).toBeNull();
    });

    it("round-trips", () => {
        for (const x of ["2026-12-20T18:00", "2027-02-15T18:00"]) {
            expect(msToLocalInput(casablancaToMs(x)!)).toBe(x);
        }
    });

    it("does not throw around offset switches", () => {
        for (const x of ["2027-02-14T02:30", "2027-03-14T02:30", "2027-03-21T03:00", "2027-02-13T23:59", "2027-03-13T23:59"]) {
            expect(() => casablancaToMs(x)).not.toThrow();
        }
    });

    it("formats in fr-FR Casablanca", () => {
        const s = formatCasablanca(Date.UTC(2026, 11, 20, 16, 0));
        expect(s).toContain("20");
        expect(s).toContain("17:00");
    });
});
