import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { getStoredSession } from "@/_core/authSession";
import RequireRole from "@/components/RequireRole";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { fmtDateTime } from "./pm/pm-format";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// ponytail: même origine que tRPC (VITE_API_URL ou /api/trpc), comme AdminSuperAssistant.
const ENDPOINT = (import.meta.env.VITE_API_URL || "/api/trpc").replace(/\/api\/trpc\/?$/, "") + "/api/wa-admin";

type Level = "member" | "admin";
type WaData = {
    state: { status: string; qr: string | null; phone: string | null; groups: { jid: string; name: string }[]; pausedUntil: number | null };
    group: { jid: string; name: string } | null;
    extraGroups?: { jid: string; name: string }[];
    members: { phone: string; name: string; level: Level }[];
    sentToday: number;
    actions: JarvisAction[];
    history?: { chat_jid: string; count: number; oldest: number | null; disabled: boolean }[];
};
export type ActionStatus = "pending" | "done" | "cancelled" | "expired" | "failed";
export type JarvisAction = {
    id: number; kind: string; summary: string; status: ActionStatus;
    author_phone: string; author_level: Level;
    created_at: number; expires_at: number; executed_at: number | null;
};

export const ACTION_STATUS_LABELS: Record<ActionStatus, string> = {
    pending: "en attente", done: "faite", cancelled: "annulée", expired: "expirée", failed: "échec",
};

const STATUS_LABELS: Record<string, string> = {
    idle: "Arrêté",
    starting: "Démarrage…",
    qr: "En attente du scan du QR code",
    connected: "Connecté",
    reconnecting: "Reconnexion…",
    logged_out: "Déconnecté par WhatsApp",
};

/** Libellé français du statut ; le numéro est ajouté quand connecté. */
export function statusLabel(status: string, phone: string | null): string {
    const base = STATUS_LABELS[status] ?? status;
    return status === "connected" && phone ? `${base} (+${phone.replace(/^\+/, "")})` : base;
}

/** « En pause jusqu'à HH:MM » si la pause est active, sinon null. */
export function pauseLabel(pausedUntil: number | null, now = Date.now()): string | null {
    if (!pausedUntil || pausedUntil <= now) return null;
    return `En pause jusqu'à ${new Date(pausedUntil).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
}

async function call(method: "GET" | "POST", body?: unknown) {
    const res = await fetch(ENDPOINT, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getStoredSession()?.accessToken ?? ""}` },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.error ?? `Erreur ${res.status}`), { status: res.status });
    return data;
}

export default function AdminWhatsapp() {
    const [data, setData] = useState<WaData | null>(null);
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const [level, setLevel] = useState<Level>("member");
    const [confirmReset, setConfirmReset] = useState(false);
    const [busy, setBusy] = useState(false);
    const [connectionLost, setConnectionLost] = useState(false);
    const [lostDetail, setLostDetail] = useState("");
    const busyRef = useRef(false);
    const mounted = useRef(true);
    const inFlight = useRef<Promise<void> | null>(null);

    // Le sondage ne notifie jamais par toast : il met seulement à jour la bannière de connexion.
    const load = useCallback(() => {
        const p: Promise<void> = (async () => {
            try {
                const d = await call("GET");
                if (!mounted.current) return;
                setData(d);
                setConnectionLost(false);
            } catch (e) {
                if (!mounted.current) return;
                const status = (e as { status?: number }).status;
                setConnectionLost(true);
                setLostDetail((status === 403 || status === 503) && e instanceof Error ? e.message : "");
            }
        })().finally(() => { if (inFlight.current === p) inFlight.current = null; });
        inFlight.current = p;
        return p;
    }, []);

    useEffect(() => {
        mounted.current = true;
        void load();
        const t = setInterval(() => { if (!inFlight.current) void load(); }, 3000);
        return () => { mounted.current = false; clearInterval(t); };
    }, [load]);

    async function act(body: Record<string, unknown>, ok?: string): Promise<boolean> {
        if (busyRef.current) return false;
        busyRef.current = true;
        setBusy(true);
        try {
            await call("POST", body);
            if (mounted.current && ok) toast.success(ok);
            // Toujours relire l'état après l'action : attendre un sondage en cours (potentiellement antérieur au POST), puis relire.
            if (inFlight.current) await inFlight.current;
            await load();
            return true;
        } catch (e) {
            if (mounted.current) toast.error(e instanceof Error ? e.message : "Erreur");
            return false;
        } finally {
            busyRef.current = false;
            if (mounted.current) setBusy(false);
        }
    }

    async function addMember(e: React.FormEvent) {
        e.preventDefault();
        if (await act({ action: "member:add", phone: phone.trim(), name: name.trim(), level }, "Membre ajouté")) {
            if (mounted.current) { setName(""); setPhone(""); }
        }
    }

    const st = data?.state;
    const paused = st ? pauseLabel(st.pausedUntil) : null;

    return (
        <RequireRole route="/admin/whatsapp">
            <div className="container mx-auto p-6 space-y-4 max-w-3xl">
                <div className="flex items-center justify-between">
                    <h1 className="text-2xl font-bold">WhatsApp Jarvis</h1>
                    <Link href="/admin"><Button variant="ghost">Retour</Button></Link>
                </div>

                <Card>
                    <CardHeader><CardTitle>Statut</CardTitle></CardHeader>
                    <CardContent className="space-y-3">
                        {connectionLost && (
                            <p role="alert" className="text-sm text-destructive">Connexion au serveur perdue, nouvelle tentative…{lostDetail ? ` (${lostDetail})` : ""}</p>
                        )}
                        {!st ? <p className="text-muted-foreground">Chargement…</p> : (
                            <>
                                <div className="flex flex-wrap items-center gap-2">
                                    <Badge variant={st.status === "connected" ? "default" : "secondary"}>{statusLabel(st.status, st.phone)}</Badge>
                                    {paused && <Badge variant="outline">{paused}</Badge>}
                                    <span className="text-sm text-muted-foreground">Envoyés sur 24 h : {data!.sentToday}</span>
                                </div>
                                {st.status === "qr" && st.qr && (
                                    <img src={st.qr} alt="QR code WhatsApp à scanner avec le téléphone du numéro dédié" className="w-56 h-56 border rounded" />
                                )}
                                {st.status === "logged_out" && (
                                    <Button variant="destructive" disabled={busy} onClick={() => setConfirmReset(true)}>Réassocier le numéro (nouveau QR)</Button>
                                )}
                                <div className="flex flex-wrap gap-2">
                                    {paused
                                        ? <Button variant="outline" disabled={busy} onClick={() => act({ action: "pause", hours: 0 }, "Envois repris")}>Reprendre</Button>
                                        : <Button variant="outline" disabled={busy} onClick={() => act({ action: "pause", hours: 6 }, "Envois en pause pour 6 h")}>Pause 6 h</Button>}
                                    <Button variant="outline" disabled={busy} onClick={() => act({ action: "test" }, "Test mis en file d'envoi")}>Envoyer un test</Button>
                                    <Button variant="outline" disabled={busy} onClick={() => act({ action: "reconnect" }, "Reconnexion lancée, patiente environ 1 minute")}>Reconnecter</Button>
                                    <Button variant="outline" disabled={busy || st.status !== "connected"} onClick={() => act({ action: "resync-contacts" }, "Resynchronisation demandée, l'annuaire se remplit en quelques minutes")}>Resynchroniser les contacts</Button>
                                </div>
                            </>
                        )}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader><CardTitle>Groupe</CardTitle></CardHeader>
                    <CardContent className="space-y-2">
                        <p className="text-sm">Groupe activé : <strong>{data?.group?.name ?? "aucun"}</strong></p>
                        <select
                            aria-label="Groupe WhatsApp du backoffice"
                            className="w-full border rounded-md h-9 px-2 bg-background"
                            disabled={busy}
                            value={data?.group?.jid ?? ""}
                            onChange={e => {
                                const g = st?.groups.find(x => x.jid === e.target.value);
                                if (g) void act({ action: "group", jid: g.jid, name: g.name || g.jid }, "Groupe activé");
                            }}
                        >
                            <option value="" disabled>Choisir un groupe…</option>
                            {st?.groups.map(g => <option key={g.jid} value={g.jid}>{g.name || g.jid}</option>)}
                        </select>
                        {st && st.groups.length > 1 && (
                            <fieldset className="space-y-1 pt-2">
                                <legend className="text-sm font-medium">Autres groupes où Jarvis répond</legend>
                                {st.groups.filter(g => g.jid !== data?.group?.jid).map(g => {
                                    const on = !!data?.extraGroups?.some(x => x.jid === g.jid);
                                    return (
                                        <label key={g.jid} className="flex items-center gap-2 text-sm">
                                            <input type="checkbox" checked={on} disabled={busy}
                                                onChange={() => void act({ action: on ? "group:remove" : "group:add", jid: g.jid, name: g.name || g.jid }, on ? "Groupe désactivé" : "Groupe activé")} />
                                            {g.name || g.jid}
                                        </label>
                                    );
                                })}
                            </fieldset>
                        )}
                        {st && st.groups.length === 0 && <p className="text-sm text-muted-foreground">Aucun groupe détecté : ajoutez le numéro dans un groupe WhatsApp.</p>}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader><CardTitle>Membres autorisés</CardTitle></CardHeader>
                    <CardContent className="space-y-4">
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-muted-foreground"><th className="py-1">Nom</th><th>Numéro</th><th>Niveau</th><th /></tr></thead>
                            <tbody>
                                {data?.members.map(m => (
                                    <tr key={m.phone} className="border-t">
                                        <td className="py-1">{m.name}</td>
                                        <td>+{m.phone.replace(/^\+/, "")}</td>
                                        <td><Badge variant={m.level === "admin" ? "default" : "secondary"}>{m.level === "admin" ? "Admin" : "Membre"}</Badge></td>
                                        <td className="text-right"><Button size="sm" variant="ghost" disabled={busy} onClick={() => act({ action: "member:remove", phone: m.phone }, "Membre retiré")}>Retirer</Button></td>
                                    </tr>
                                ))}
                                {data && data.members.length === 0 && <tr><td colSpan={4} className="py-2 text-muted-foreground">Aucun membre autorisé.</td></tr>}
                            </tbody>
                        </table>
                        <form onSubmit={addMember} className="flex flex-wrap gap-2">
                            <Input className="flex-1 min-w-32" placeholder="Nom" value={name} onChange={e => setName(e.target.value)} aria-label="Nom" />
                            <Input className="flex-1 min-w-40" placeholder="+212612345678" value={phone} onChange={e => setPhone(e.target.value)} aria-label="Numéro international" />
                            <select className="border rounded-md h-9 px-2 bg-background" value={level} onChange={e => setLevel(e.target.value as Level)} aria-label="Niveau">
                                <option value="member">Membre</option>
                                <option value="admin">Admin</option>
                            </select>
                            <Button type="submit" disabled={busy}>Ajouter</Button>
                        </form>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader><CardTitle>Actions de Jarvis</CardTitle></CardHeader>
                    <CardContent>
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-muted-foreground"><th className="py-1">Action</th><th>Auteur</th><th>Statut</th><th>Heure</th></tr></thead>
                            <tbody>
                                {data?.actions?.map(a => (
                                    <tr key={a.id} className="border-t">
                                        <td className="py-1">{a.summary}</td>
                                        <td>+{a.author_phone.replace(/^\+/, "")} ({a.author_level === "admin" ? "Admin" : "Membre"})</td>
                                        <td><Badge variant={a.status === "failed" ? "destructive" : a.status === "done" ? "default" : "secondary"}>{ACTION_STATUS_LABELS[a.status] ?? a.status}</Badge></td>
                                        <td>{a.created_at ? fmtDateTime(a.created_at) : "—"}</td>
                                    </tr>
                                ))}
                                {data && !data.actions?.length && <tr><td colSpan={4} className="py-2 text-muted-foreground">Aucune action pour le moment</td></tr>}
                            </tbody>
                        </table>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader><CardTitle>Historique</CardTitle></CardHeader>
                    <CardContent>
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-muted-foreground"><th className="py-1">Conversation</th><th>Messages</th><th>État</th><th>Plus ancien</th></tr></thead>
                            <tbody>
                                {data?.history?.map(h => (
                                    <tr key={h.chat_jid} className="border-t">
                                        <td className="py-1">{data.state.groups.find(g => g.jid === h.chat_jid)?.name ?? h.chat_jid}</td>
                                        <td>{h.count}</td>
                                        <td>{h.disabled ? "Désactivé" : "Enregistré"}</td>
                                        <td>{h.oldest ? fmtDateTime(h.oldest) : "—"}</td>
                                    </tr>
                                ))}
                                {data && !data.history?.length && <tr><td colSpan={4} className="py-2 text-muted-foreground">Aucun message enregistré pour le moment (désactiver : <code>#mrjar historique off</code> dans WhatsApp)</td></tr>}
                            </tbody>
                        </table>
                    </CardContent>
                </Card>

                <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>Réassocier le numéro ?</AlertDialogTitle>
                            <AlertDialogDescription>L'ancienne session est effacée et un nouveau QR code apparaîtra d'ici environ 5 minutes.</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>Annuler</AlertDialogCancel>
                            <AlertDialogAction disabled={busy} onClick={() => void act({ action: "reset" }, "Session effacée, nouveau QR dans quelques minutes")}>Réassocier</AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            </div>
        </RequireRole>
    );
}
