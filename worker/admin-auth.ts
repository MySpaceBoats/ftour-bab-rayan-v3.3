// Auth partagée des routes admin du worker (wa-admin, pm-admin).
import type { Env } from "./index";
import { createWorkerContext } from "./context";

export type AdminUser = { role: string; isDemo?: boolean; id?: number; email?: string };
export type Auth = (r: Request, e: Env) => Promise<AdminUser | null>;

export const defaultAuth: Auth = async (r, e) => (await createWorkerContext(r, e)).user as AdminUser | null;

export const isAdmin = (user: { role: string; isDemo?: boolean } | null | undefined): boolean =>
    !!user && !user.isDemo && (user.role === "admin" || user.role === "super_admin");
