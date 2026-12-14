import { useState } from "react";
import { Link } from "wouter";
import RequireRole from "@/components/RequireRole";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { fmtDateTime } from "./pm-format";
import { usePm } from "./usePm";

export default function AdminCalendrier() {
    const { data, busy, act } = usePm();
    const [title, setTitle] = useState("");
    const [starts, setStarts] = useState("");
    const [ends, setEnds] = useState("");
    const [notes, setNotes] = useState("");

    async function add(e: React.FormEvent) {
        e.preventDefault();
        if (await act({ action: "event:add", title: title.trim(), starts, ends: ends || null, notes: notes.trim() }, "Événement ajouté")) {
            setTitle(""); setStarts(""); setEnds(""); setNotes("");
        }
    }

    return (
        <RequireRole route="/admin/calendrier-equipe">
            <div className="container mx-auto p-6 space-y-4 max-w-3xl">
                <div className="flex items-center justify-between">
                    <h1 className="text-2xl font-bold">Calendrier d'équipe</h1>
                    <Link href="/admin"><Button variant="ghost">Retour</Button></Link>
                </div>
                <Card>
                    <CardHeader><CardTitle>Nouvel événement (heure du Maroc)</CardTitle></CardHeader>
                    <CardContent>
                        <form onSubmit={add} className="grid gap-2">
                            <label htmlFor="ev-title" className="text-sm font-medium">Titre</label>
                            <Input id="ev-title" value={title} onChange={e => setTitle(e.target.value)} required />
                            <label htmlFor="ev-start" className="text-sm font-medium">Début</label>
                            <Input id="ev-start" type="datetime-local" value={starts} onChange={e => setStarts(e.target.value)} required />
                            <label htmlFor="ev-end" className="text-sm font-medium">Fin (facultatif)</label>
                            <Input id="ev-end" type="datetime-local" value={ends} onChange={e => setEnds(e.target.value)} />
                            <label htmlFor="ev-notes" className="text-sm font-medium">Notes (facultatif)</label>
                            <Input id="ev-notes" value={notes} onChange={e => setNotes(e.target.value)} />
                            <div><Button type="submit" disabled={busy || !title.trim() || !starts}>Ajouter</Button></div>
                        </form>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader><CardTitle>À venir</CardTitle></CardHeader>
                    <CardContent className="space-y-3">
                        {!data && <p className="text-muted-foreground">Chargement…</p>}
                        {data?.events.length === 0 && <p className="text-muted-foreground">Aucun événement.</p>}
                        {data?.events.map(ev => (
                            <div key={ev.id} className="border-t pt-2 flex items-start justify-between gap-2">
                                <div>
                                    <p className="font-medium">{ev.title}</p>
                                    <p className="text-sm text-muted-foreground">{fmtDateTime(ev.starts_at)}{ev.ends_at ? ` → ${fmtDateTime(ev.ends_at)}` : ""}</p>
                                    {ev.notes && <p className="text-sm">{ev.notes}</p>}
                                </div>
                                <Button size="sm" variant="ghost" disabled={busy} aria-label={`Supprimer l'événement ${ev.title}`} onClick={() => act({ action: "event:delete", id: ev.id }, "Événement supprimé")}>Supprimer</Button>
                            </div>
                        ))}
                    </CardContent>
                </Card>
            </div>
        </RequireRole>
    );
}
