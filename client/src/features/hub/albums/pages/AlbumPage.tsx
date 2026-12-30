import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { toast } from "sonner";
import { Download, Flag, Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import HubShell from "../../components/HubShell";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "../../components/StatePanel";
import { useHubMember } from "../../useHubMember";
import { uploadAlbumImage } from "../../api";
import * as al from "../albums-api";

const select = "rounded-md border border-slate-300 bg-white px-2 py-1 text-sm";
const options = Object.entries(al.VISIBILITY_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>);

export default function AlbumPage() {
  const { lang } = useI18n();
  const me = useHubMember();
  const [, navigate] = useLocation();
  const [, params] = useRoute("/:lang/benevole/espace/albums/:id");
  const albumId = Number(params?.id);
  const base = `/${lang}/benevole/espace/albums`;
  const [data, setData] = useState<{ album: al.AlbumCard; photos: al.Photo[] } | null>(null);
  const [error, setError] = useState("");
  const [visibility, setVisibility] = useState<al.Visibility>("public");
  const [sending, setSending] = useState("");

  const load = useCallback(async () => {
    try { setData(await al.getAlbum(albumId)); setError(""); } catch (e) { setError((e as Error).message); }
  }, [albumId]);
  useEffect(() => { if (me) void load(); }, [me, load]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toast.success(ok); } catch (e) { toast.error((e as Error).message); }
  };

  async function send(files: File[]) {
    let failed = 0;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setSending(`Envoi ${i + 1}/${files.length}…`);
      try { await al.addPhoto(albumId, await uploadAlbumImage(file), visibility); }
      catch (e) { failed++; toast.error(`${file.name} : ${(e as Error).message}`); }
    }
    setSending("");
    if (failed < files.length) toast.success(`${files.length - failed} photo(s) ajoutée(s)`);
    await load();
  }

  if (!me) return null;
  const album = data?.album;
  const canRemove = !!album && (album.mine || me.role === "moderator");
  return (
    <HubShell me={me}>
      <div className="space-y-4">
        <Link href={base} className="text-sm text-blue-800 hover:underline">← Tous les albums</Link>
        {error && <ErrorPanel message={error} onRetry={() => void load()} />}
        {!error && !data && <LoadingPanel label="Chargement de l'album…" />}
        {!error && data && album && (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="break-words text-xl font-bold">{album.title}</h1>
                <p className="text-sm text-slate-500">{album.owner.display_name} · {data.photos.length} photo{data.photos.length > 1 ? "s" : ""}</p>
                {album.description && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{album.description}</p>}
              </div>
              {canRemove && (
                <Button variant="outline" size="sm" className="bg-white text-red-700" onClick={() => window.confirm("Supprimer cet album et ses photos ?") && run(async () => { await al.removeAlbum(album.id); navigate(base); }, "Album supprimé")}>
                  <Trash2 size={16} className="mr-1" aria-hidden /> Supprimer l'album
                </Button>
              )}
            </div>

            {album.mine && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <label className="text-sm font-medium">Visible par{" "}
                  <select className={select} value={visibility} onChange={e => setVisibility(e.target.value as al.Visibility)}>{options}</select>
                </label>
                <label className={`inline-flex cursor-pointer items-center gap-2 rounded-lg bg-blue-800 px-3 py-2 text-sm font-medium text-white focus-within:outline-2 focus-within:outline-blue-500 ${sending ? "pointer-events-none opacity-60" : ""}`}>
                  {sending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Upload size={16} aria-hidden />}
                  <span role="status">{sending || "Ajouter des photos"}</span>
                  <input type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only" disabled={!!sending}
                    onChange={e => { const files = Array.from(e.target.files ?? []); e.target.value = ""; if (files.length) void send(files); }} />
                </label>
              </div>
            )}

            {data.photos.length === 0 && <EmptyPanel title="Aucune photo" />}
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {data.photos.map((p, i) => (
                <li key={p.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                  {p.url && (
                    <a href={p.url} target="_blank" rel="noreferrer">
                      <img src={p.url} alt={`Photo ${i + 1} de l'album ${album.title}`} loading="lazy" className="aspect-square w-full object-cover" />
                    </a>
                  )}
                  <div className="flex items-center justify-between gap-1 p-2">
                    {album.mine ? (
                      <select className={select} aria-label="Visibilité de la photo" value={p.visibility}
                        onChange={e => run(async () => { await al.setVisibility(p.id, e.target.value as al.Visibility); await load(); }, "Visibilité modifiée")}>
                        {options}
                      </select>
                    ) : <span />}
                    <span className="flex">
                      <Button variant="ghost" size="icon" aria-label="Télécharger" onClick={() => p.url && run(() => al.downloadPhoto(p.url!, `photo-${p.id}`))}><Download size={16} /></Button>
                      {!album.mine && (
                        <Button variant="ghost" size="icon" aria-label="Signaler" onClick={() => { const reason = window.prompt("Pourquoi signaler cette photo ?")?.trim(); if (reason) void run(() => al.reportPhoto(p.id, reason), "Signalement envoyé"); }}><Flag size={16} /></Button>
                      )}
                      {canRemove && (
                        <Button variant="ghost" size="icon" aria-label="Supprimer" onClick={() => window.confirm("Supprimer cette photo ?") && run(async () => { await al.removePhoto(p.id); await load(); }, "Photo supprimée")}><Trash2 size={16} /></Button>
                      )}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </HubShell>
  );
}
