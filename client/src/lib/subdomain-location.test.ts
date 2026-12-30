import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

describe("community subdomain", () => {
  it("maps the short URL of every hub route of App.tsx back to it", async () => {
    vi.stubGlobal("window", { location: { hostname: "communityspace.ftourbabrayan.ma" } });
    const { toExternal, toInternal } = await import("./subdomain-location");
    const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    const paths = [...app.matchAll(/path="\/:lang(\/benevole\/espace[^"]*)"/g)].map(m => `/fr${m[1].replace(/:\w+/g, "1")}`);
    expect(paths.length).toBeGreaterThan(20);
    for (const p of paths) expect(toInternal(toExternal(p)), p).toBe(p);
    vi.unstubAllGlobals();
  });
});
