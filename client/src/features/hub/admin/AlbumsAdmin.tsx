import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import * as al from "../albums/albums-api";

export default function AlbumsAdmin() {
  const [reports, setReports] = useState<al.PhotoReport[]>([]);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => al.adminReports().then(setReports).catch(e => { toast.error((e as Error).message); }), []);
  useEffect(() => { void reload(); }, [reload]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await reload(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Photos d'albums signalées ({reports.length})</h2>
      {reports.length === 0 && <p className="text-sm text-muted-foreground">Aucun signalement.</p>}
      {reports.map(r => (
        <div key={r.id} className="flex gap-3 rounded-lg border p-3 text-sm">
          {r.url && <a href={r.url} target="_blank" rel="noreferrer"><img src={r.url} alt="Photo signalée" className="h-20 w-20 rounded object-cover" /></a>}
          <div className="space-y-1">
            <p>Album « {r.album_title} » — signalé par {r.reporter} : « {r.reason} »</p>
            <div className="flex gap-2">
              <Button size="sm" variant="destructive" disabled={busy || r.status === "hidden"} onClick={() => window.confirm("Masquer cette photo ?") && run(() => al.adminHide(r.photo_id))}>
                {r.status === "hidden" ? "Déjà masquée" : "Masquer"}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => al.adminDismiss(r.id))}>Ignorer</Button>
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}
