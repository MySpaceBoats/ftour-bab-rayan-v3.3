import { useState } from "react";
import { Link } from "wouter";
import RequireRole from "@/components/RequireRole";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { dueLabel, fmtDateTime } from "./pm-format";
import { usePm } from "./usePm";

export default function AdminTachesRappels() {
    const { data, busy, act } = usePm();
    const [title, setTitle] = useState("");
    const [assignee, setAssignee] = useState("");
    const [due, setDue] = useState("");
    const [rText, setRText] = useState("");
    const [rDue, setRDue] = useState("");

    async function addTask(e: React.FormEvent) {
        e.preventDefault();
        if (await act({ action: "task:add", title: title.trim(), assignee: assignee.trim(), due: due || null }, "Tâche ajoutée")) {
            setTitle(""); setAssignee(""); setDue("");
        }
    }
    async function addReminder(e: React.FormEvent) {
        e.preventDefault();
        if (await act({ action: "reminder:add", text: rText.trim(), due: rDue }, "Rappel ajouté")) {
            setRText(""); setRDue("");
        }
    }

    return (
        <RequireRole route="/admin/taches">
            <div className="container mx-auto p-6 space-y-4 max-w-3xl">
                <div className="flex items-center justify-between">
                    <h1 className="text-2xl font-bold">Tâches et rappels</h1>
                    <Link href="/admin"><Button variant="ghost">Retour</Button></Link>
                </div>

                <Card>
                    <CardHeader><CardTitle>Tâches</CardTitle></CardHeader>
                    <CardContent className="space-y-4">
                        <form onSubmit={addTask} className="grid gap-2">
                            <label htmlFor="t-title" className="text-sm font-medium">Titre</label>
                            <Input id="t-title" value={title} onChange={e => setTitle(e.target.value)} required />
                            <label htmlFor="t-assignee" className="text-sm font-medium">Responsable (facultatif)</label>
                            <Input id="t-assignee" value={assignee} onChange={e => setAssignee(e.target.value)} />
                            <label htmlFor="t-due" className="text-sm font-medium">Échéance, heure du Maroc (facultatif)</label>
                            <Input id="t-due" type="datetime-local" value={due} onChange={e => setDue(e.target.value)} />
                            <div><Button type="submit" disabled={busy || !title.trim()}>Ajouter</Button></div>
                        </form>
                        {!data && <p className="text-muted-foreground">Chargement…</p>}
                        {data?.tasks.length === 0 && <p className="text-muted-foreground">Aucune tâche.</p>}
                        {data?.tasks.map(t => (
                            <div key={t.id} className="border-t pt-2 flex items-start justify-between gap-2">
                                <div>
                                    <p className={t.status === "done" ? "line-through text-muted-foreground" : "font-medium"}>{t.title}</p>
                                    <p className="text-sm text-muted-foreground">
                                        {t.assignee || "non assignée"} · {t.status === "done" ? "terminée" : dueLabel(t.due_at)}
                                    </p>
                                </div>
                                <div className="flex gap-1">
                                    <Button size="sm" variant="outline" disabled={busy} onClick={() => act({ action: "task:status", id: t.id, status: t.status === "done" ? "open" : "done" })}>
                                        {t.status === "done" ? "Rouvrir" : "Terminée"}
                                    </Button>
                                    <Button size="sm" variant="ghost" disabled={busy} aria-label={`Supprimer la tâche ${t.title}`} onClick={() => act({ action: "task:delete", id: t.id }, "Tâche supprimée")}>Supprimer</Button>
                                </div>
                            </div>
                        ))}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader><CardTitle>Rappels</CardTitle></CardHeader>
                    <CardContent className="space-y-4">
                        <form onSubmit={addReminder} className="grid gap-2">
                            <label htmlFor="r-text" className="text-sm font-medium">Texte du rappel</label>
                            <Input id="r-text" value={rText} onChange={e => setRText(e.target.value)} required />
                            <label htmlFor="r-due" className="text-sm font-medium">Quand, heure du Maroc</label>
                            <Input id="r-due" type="datetime-local" value={rDue} onChange={e => setRDue(e.target.value)} required />
                            <div><Button type="submit" disabled={busy || !rText.trim() || !rDue}>Ajouter</Button></div>
                        </form>
                        {data?.reminders.length === 0 && <p className="text-muted-foreground">Aucun rappel.</p>}
                        {data?.reminders.map(r => (
                            <div key={r.id} className="border-t pt-2 flex items-start justify-between gap-2">
                                <div>
                                    <p>{r.text}</p>
                                    <p className="text-sm text-muted-foreground">{fmtDateTime(r.due_at)}</p>
                                </div>
                                <div className="flex items-center gap-2">
                                    <Badge variant={r.status === "pending" ? "default" : "secondary"}>{r.status === "pending" ? "En attente" : r.status === "sent" ? "Mis en file" : "Annulé"}</Badge>
                                    {r.status === "pending" && (
                                        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Annuler le rappel ${r.text}`} onClick={() => act({ action: "reminder:cancel", id: r.id }, "Rappel annulé")}>Annuler</Button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </CardContent>
                </Card>
            </div>
        </RequireRole>
    );
}
