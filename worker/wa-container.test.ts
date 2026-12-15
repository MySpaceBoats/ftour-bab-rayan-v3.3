import { describe, expect, it, vi } from "vitest";
import { fakeWaDb } from "./wa-test-utils";
import { keepWaAgentAlive } from "./wa-container";
import * as store from "./wa-store";

const full = () => ({ DB: fakeWaDb(), WA_AGENT: {} as any, WA_AGENT_API: "https://w.example", WA_AGENT_SECRET: "s", WA_SESSION_KEY: "k" });

describe("keepWaAgentAlive", () => {
    it.each(["WA_AGENT_SECRET", "WA_SESSION_KEY", "WA_AGENT", "WA_AGENT_API"])("skips without %s", async key => {
        const env: any = full();
        delete env[key];
        const getStub = vi.fn();
        expect(await keepWaAgentAlive(env, getStub)).toBe("skipped");
        expect(getStub).not.toHaveBeenCalled();
    });

    it("skips when logged out", async () => {
        const env = full();
        await store.saveState(env.DB, { status: "logged_out" });
        const getStub = vi.fn();
        expect(await keepWaAgentAlive(env as any, getStub)).toBe("skipped");
        expect(getStub).not.toHaveBeenCalled();
    });

    it("starts the container with GET /health", async () => {
        const fetch = vi.fn(async (_r: Request) => new Response("ok"));
        expect(await keepWaAgentAlive(full() as any, () => ({ fetch }))).toBe("started");
        const req = fetch.mock.calls[0][0];
        expect(req.method).toBe("GET");
        expect(new URL(req.url).pathname).toBe("/health");
    });
});
