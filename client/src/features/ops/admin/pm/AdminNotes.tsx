import { useState } from "react";
import { Link } from "wouter";
import RequireRole from "@/components/RequireRole";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { fmtDateTime } from "./pm-format";
import { usePm } from "./usePm";

export default function AdminNotes() {
    const { data, busy, act } = usePm();
    const [text, setText] = useState("");

    async function add(e: React.FormEvent) {
        e.preventDefault();
        if (await act({ action: "note:add", text: text.trim() }, "Note ajoutée")) setText("");
    }

    return (
        <RequireRole route="/admin/notes">
            <div className="container mx-auto p-6 space-y-4 max-w-3xl">
                <div className="flex items-center justify-between">
                    <h1 className="text-2xl font-bold">Notes d'équipe</h1>
                    <Link href="/admin"><Button variant="ghost">Retour</Button></Link>
                </div>
                <Card>
                    <CardHeader><CardTitle>Nouvelle note</CardTitle></CardHeader>
                    <CardContent>
                        <form onSubmit={add} className="space-y-2">
                            <label htmlFor="note-text" className="text-sm font-medium">Texte de la note</label>
                            <Textarea id="note-text" value={text} onChange={e => setText(e.target.value)} required />
                            <Button type="submit" disabled={busy || !text.trim()}>Ajouter</Button>
                        </form>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader><CardTitle>Notes</CardTitle></CardHeader>
                    <CardContent className="space-y-3">
                        {!data && <p className="text-muted-foreground">Chargement…</p>}
                        {data?.notes.length === 0 && <p className="text-muted-foreground">Aucune note.</p>}
                        {data?.notes.map(n => (
                            <div key={n.id} className="border-t pt-2 flex items-start justify-between gap-2">
                                <div>
                                    <p className="whitespace-pre-wrap">{n.text}</p>
                                    <p className="text-xs text-muted-foreground">{n.author} · {fmtDateTime(n.created_at)}</p>
                                </div>
                                <Button size="sm" variant="ghost" disabled={busy} aria-label={`Supprimer la note ${n.id}`} onClick={() => act({ action: "note:delete", id: n.id }, "Note supprimée")}>Supprimer</Button>
                            </div>
                        ))}
                    </CardContent>
                </Card>
            </div>
        </RequireRole>
    );
}
