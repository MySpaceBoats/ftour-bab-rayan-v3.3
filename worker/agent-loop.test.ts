import { afterEach, expect, it, vi } from "vitest";
import { runAgent } from "./agent-loop";

afterEach(() => vi.unstubAllGlobals());

it("maxSteps = 2 : la 3e requête n'envoie plus d'outils", async () => {
  const bodies: Record<string, unknown>[] = [];
  const toolCall = { choices: [{ message: { content: "", tool_calls: [{ id: "c1", function: { name: "t", arguments: "{}" } }] } }] };
  const final = { choices: [{ message: { content: "fin" } }] };
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => {
    const b = JSON.parse(init.body); bodies.push(b);
    return new Response(JSON.stringify("tools" in b ? toolCall : final), { status: 200 });
  }));
  const ps = [{ name: "p", url: "http://x", key: "k", extra: {}, models: ["m:free"] }];
  const tool = { name: "t", description: "d", parameters: {}, run: async () => "ok" } as any;
  expect(await runAgent(ps, "sys", [{ role: "user", content: "hi" }], [tool], 2)).toBe("fin");
  expect(bodies.map(b => "tools" in b)).toEqual([true, true, false]);
});
