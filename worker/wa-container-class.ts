import { Container } from "@cloudflare/containers";
import type { Env } from "./index";

export class WaAgent extends Container<Env> {
    defaultPort = 8080;
    sleepAfter = "1h"; // ponytail: le cron renouvelle le délai chaque minute ; 1h = marge si le cron saute
    envVars = { API: this.env.WA_AGENT_API ?? "", SECRET: this.env.WA_AGENT_SECRET ?? "", MAIL_PASSWORDS: this.env.MAIL_PASSWORDS ?? "" };
}
