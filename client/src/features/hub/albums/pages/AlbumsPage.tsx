import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { Images, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import HubShell from "../../components/HubShell";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "../../components/StatePanel";
import { useHubMember } from "../../useHubMember";
import * as al from "../albums-api";

export default function AlbumsPage() {
  const { lang } = useI18n();
  const me = useHubMember();
  const [, navigate] = useLocation();
  const base = `/${lang}/benevole/espace/albums`;
  const [mine, setMine] = useState(false);
  const [items, setItems] = useState<al.AlbumCard[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(async (cursor: number | null = null) => {
    const id = ++reqId.current;
    if (!cursor) setStatus("loading");
    try {
      const r = await al.listAlbums({ mine, cursor });
      if (id !== reqId.current) return;
      setItems(prev => (cursor ? [...prev, ...r.albums] : r.albums));
      setNext(r.nextCursor);
      setStatus("ready");
    } catch (e) {
      if (id !== reqId.current) return;
      if (cursor) toast.error((e as Error).message);
      else { setError((e as Error).message); setStatus("error"); }
    }
  }, [mine]);

  useEffect(() => { if (me) void load(); }, [me, load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const { id } = await al.createAlbum({ title, description });
      navigate(`${base}/${id}`);
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  }

  if (!me) return null;
  return (
    <HubShell me={me}>
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="flex items-center gap-2 text-xl font-bold"><Images size={22} aria-hidden /> Albums</h1>
          <Button onClick={() => setCreating(c => !c)} aria-expanded={creating}><Plus size={16} className="mr-1" aria-hidden /> Nouvel album</Button>
        </div>
        <div className="flex gap-2" role="group" aria-label="Filtre">
          {[false, true].map(v => (
            <Button key={String(v)} size="sm" variant={mine === v ? "default" : "outline"} aria-pressed={mine === v} onClick={() => setMine(v)}>{v ? "Mes albums" : "Tous"}</Button>
          ))}
        </div>

        {creating && (
          <form onSubmit={create} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <label className="block text-sm font-medium">
              Titre
              <Input value={title} onChange={e => setTitle(e.target.value)} maxLength={80} required className="mt-1" />
            </label>
            <label className="block text-sm font-medium">
              Description
              <Textarea value={description} onChange={e => setDescription(e.target.value)} maxLength={500} rows={3} className="mt-1" />
            </label>
            <Button type="submit" disabled={busy || !title.trim()}>
              {busy && <Loader2 size={16} className="mr-2 animate-spin" aria-hidden />} Créer l'album
            </Button>
          </form>
        )}

        {status === "loading" && <LoadingPanel label="Chargement des albums…" />}
        {status === "error" && <ErrorPanel message={error || "Impossible de charger les albums."} onRetry={() => void load()} />}
        {status === "ready" && items.length === 0 && <EmptyPanel title="Aucun album pour l'instant" description="Crée un album et ajoute tes photos." />}
        {status === "ready" && items.length > 0 && (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {items.map(a => (
              <li key={a.id}>
                <Link href={`${base}/${a.id}`} className="block overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm hover:border-blue-300">
                  {a.cover
                    ? <img src={a.cover} alt="" loading="lazy" className="aspect-square w-full object-cover" />
                    : <span className="flex aspect-square items-center justify-center bg-slate-100 text-slate-400"><Images size={32} aria-hidden /></span>}
                  <span className="block p-3">
                    <span className="block truncate font-semibold">{a.title}</span>
                    <span className="block truncate text-xs text-slate-500">{a.owner.display_name} · {a.photo_count} photo{a.photo_count > 1 ? "s" : ""}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {status === "ready" && next && <div className="text-center"><Button variant="outline" className="bg-white" onClick={() => void load(next)}>Voir plus</Button></div>}
      </div>
    </HubShell>
  );
}
