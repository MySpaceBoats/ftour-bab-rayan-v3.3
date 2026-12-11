import { Container } from "@cloudflare/containers";
import type { Env } from "./index";

export class WaAgent extends Container<Env> {
    defaultPort = 8080;
    sleepAfter = "10m";
    envVars = { API: this.env.WA_AGENT_API ?? "", SECRET: this.env.WA_AGENT_SECRET ?? "" };
}
