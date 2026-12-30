import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Loader2, Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as hub from "../api";
import Composer from "../components/Composer";
import PostCard from "../components/PostCard";
import HubShell from "../components/HubShell";
import Avatar from "../components/Avatar";
import { IdentityForm, PasswordTab, ResetPasswordForm } from "../components/HubLoginForms";
import type { FeedScope } from "../api";
import { useI18n } from "@/i18n";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "../components/StatePanel";

const EMAIL_KEY = "hub_login_email";
const SCOPE_KEY = "hub.feedScope";
const SCOPES: { id: FeedScope; label: string }[] = [
  { id: "all", label: "Tous" }, { id: "friends", label: "Amis" }, { id: "following", label: "Abonnements" }, { id: "favorites", label: "Favoris" },
];
const readScope = (): FeedScope => {
  try { const v = localStorage.getItem(SCOPE_KEY); return SCOPES.some(s => s.id === v) ? (v as FeedScope) : "all"; } catch { return "all"; }
};

/** Logged-out screen frame: gradient background, white card, logo header. */
function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    // Same light scope as HubShell: this screen has its own frame and is the first thing a
    // volunteer sees, so the input and button must not inherit the app's cream foreground.
    <div data-theme="light" className="flex min-h-screen items-center justify-center bg-gradient-to-br from-blue-900 via-blue-800 to-blue-600 p-4 text-slate-900">
      <div className="w-full max-w-md space-y-5 rounded-2xl bg-white p-8 shadow-2xl">
        <div className="flex flex-col items-center gap-3 text-center">
          <img src="/logo-bab-rayan.svg" alt="" className="h-16 w-16" />
          <h1 className="text-2xl font-bold text-slate-900">Espace bénévole</h1>
          <p className="text-sm text-slate-600">Le coin des bénévoles Ftour Bab Rayan : partagez des photos, des nouvelles et des remerciements avec toute l'équipe.</p>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function HubPage() {
  const [me, setMe] = useState<hub.Member | null | undefined>(undefined); // undefined = loading
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null); // expired or already-used link
  const [notice, setNotice] = useState<string | null>(null); // e.g. session expired mid-visit
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [withPassword, setWithPassword] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [complete, setComplete] = useState<boolean | null>(null); // first-connection form filled
  const [pinned, setPinned] = useState<hub.Post[]>([]);
  const [posts, setPosts] = useState<hub.Post[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [feedStatus, setFeedStatus] = useState<"loading" | "ready" | "error">("loading");
  const [feedError, setFeedError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const { lang } = useI18n();
  const [scope, setScope] = useState<FeedScope>(readScope);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const started = useRef(false); // StrictMode runs effects twice: the magic link is single-use
  const hasContentRef = useRef(false); // read inside load() without making it a dependency
  hasContentRef.current = posts.length > 0 || pinned.length > 0;

  /**
   * `silent` reloads (after posting, liking, deleting) keep what is on screen instead of
   * swapping the feed for a spinner; only a first load or an explicit retry shows the loader.
   */
  const load = useCallback(async (cursor: number | null = null, opts: { silent?: boolean } = {}) => {
    const keepContent = opts.silent === true && hasContentRef.current;
    if (cursor === null) {
      if (!keepContent) { setFeedStatus("loading"); setFeedError(""); }
    } else {
      setLoadingMore(true);
    }
    const used = scope;
    try {
      const f = await hub.getFeed(cursor, used);
      if (used !== scopeRef.current) return; // filter changed while loading: drop the stale page
      if (cursor === null) { setPinned(f.pinned); setPosts(f.posts); } else setPosts(p => [...p, ...f.posts]);
      setNext(f.nextCursor);
      setFeedStatus("ready");
    } catch (e) {
      if (used !== scopeRef.current) return; // stale request for an old filter
      if (e instanceof hub.HubApiError && e.status === 401) {
        hub.setHubToken(null);
        setMe(null);
        setNotice("Votre session a expiré. Demandez un nouveau lien de connexion.");
      } else if (cursor === null && !keepContent) {
        setFeedStatus("error");
        setFeedError((e as Error).message);
      } else {
        // what is already on screen stays usable: only the refresh or the extra page failed
        toast.error((e as Error).message);
      }
    } finally {
      if (cursor !== null) setLoadingMore(false);
    }
  }, [scope]);

  useEffect(() => {
    const onUnauthorized = () => { setMe(null); setNotice("Votre session a expiré. Connectez-vous de nouveau."); };
    window.addEventListener("hub:unauthorized", onUnauthorized);
    return () => window.removeEventListener("hub:unauthorized", onUnauthorized);
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    try { setEmail(localStorage.getItem(EMAIL_KEY) ?? ""); } catch { /* storage unavailable */ }
    (async () => {
      const qs = new URLSearchParams(window.location.search);
      const token = qs.get("token");
      const reset = qs.get("reset");
      const recovery = qs.get("recovery");
      if (token || reset || recovery) window.history.replaceState({}, "", window.location.pathname);
      if (reset) setResetToken(reset);
      if (recovery) {
        try { await hub.verifyRecovery(recovery); toast.success("Adresse de récupération confirmée"); }
        catch (e) { toast.error((e as Error).message); }
      }
      try {
        if (token) {
          const r = await hub.verifyLogin(token);
          hub.setHubToken(r.session);
          setMe(r.member);
        } else if (hub.getHubToken()) setMe(await hub.getMe());
        else setMe(null);
      } catch (e) {
        // only a 401 invalidates the stored session; a network error must not log the user out
        if (token || (e instanceof hub.HubApiError && e.status === 401)) hub.setHubToken(null);
        else toast.error((e as Error).message);
        setMe(null);
        if (token) setLoginError("Ce lien de connexion a expiré ou a déjà été utilisé. Entrez votre email ci-dessous.");
      }
    })();
  }, []);

  useEffect(() => { if (me && complete) load(); }, [me, complete, load]);

  // ponytail: the form gate lives on this page only (every login lands here); add a server gate if deep links must be blocked too
  useEffect(() => {
    if (!me) { setComplete(null); return; }
    hub.getIdentity().then(r => setComplete(r.complete)).catch(e => toast.error((e as Error).message));
  }, [me?.id]);

  const sendLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!value || busy) return;
    setBusy(true);
    setLoginError(null);
    try {
      await hub.requestLogin(value);
      try { localStorage.setItem(EMAIL_KEY, value); } catch { /* storage unavailable */ }
      setLinkSent(true);
    } catch (err) {
      setLoginError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (resetToken) {
    return (
      <AuthFrame>
        <ResetPasswordForm
          token={resetToken}
          onCancel={() => setResetToken(null)}
          onSession={r => { hub.setHubToken(r.session); setResetToken(null); setLoginError(null); setNotice(null); setMe(r.member); }}
        />
      </AuthFrame>
    );
  }

  if (me === undefined) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-100"><Loader2 className="animate-spin text-blue-700" /></div>;
  }

  if (me && complete !== true) {
    return (
      <AuthFrame>
        {complete === false ? <IdentityForm onDone={() => setComplete(true)} /> : <Loader2 className="mx-auto animate-spin text-blue-700" />}
      </AuthFrame>
    );
  }

  if (me === null) {
    return (
      <AuthFrame>
          {loginError && (
            <p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-900">{loginError}</p>
          )}
          {notice && (
            <p role="status" className="rounded-lg bg-blue-50 p-4 text-sm text-blue-900">{notice}</p>
          )}

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              {[false, true].map(v => (
                <button key={String(v)} type="button" aria-pressed={withPassword === v} onClick={() => setWithPassword(v)}
                  className={`rounded-lg px-3 py-2 text-sm font-medium ${withPassword === v ? "bg-blue-700 text-white" : "bg-slate-100 text-slate-700"}`}>
                  {v ? "Mot de passe" : "Lien par email"}
                </button>
              ))}
            </div>
            {linkSent && !withPassword && <p role="status" className="rounded-lg bg-blue-50 p-4 text-sm text-blue-900">Si cette adresse est autorisée, un lien de connexion vient d'y être envoyé (valable 15 minutes).</p>}
            {withPassword ? (
              <PasswordTab initialEmail={email} onSession={r => { hub.setHubToken(r.session); setNotice(null); setLoginError(null); setMe(r.member); }} />
            ) : (
              <form onSubmit={sendLink} className="space-y-5">
                <div className="space-y-1.5">
                  <label htmlFor="hub-email" className="text-sm font-medium text-slate-700">Votre adresse email</label>
                  <Input
                    id="hub-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="L'email de votre inscription"
                    className="h-11"
                  />
                </div>
                <Button type="submit" className="h-11 w-full bg-blue-700 hover:bg-blue-800" disabled={busy || !email.trim()}>
                  {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : "Recevoir mon lien de connexion"}
                </Button>
              </form>
            )}
          </div>
      </AuthFrame>
    );
  }

  const right = (
    <>
      <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-sm" aria-label="Annonces de l'équipe">
        <h2 className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-900"><Pin size={16} aria-hidden /> Annonces de l'équipe</h2>
        {pinned.length === 0 && <p className="text-sm text-amber-900/70">Aucune annonce pour le moment.</p>}
        <ul className="space-y-3">
          {pinned.map(p => (
            <li key={p.id} className="text-sm text-slate-800">
              <p className="line-clamp-4 whitespace-pre-wrap break-words">{p.body}</p>
              <p className="mt-1 text-xs text-slate-500">{p.author.display_name}</p>
            </li>
          ))}
        </ul>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600 shadow-sm">
        <h2 className="mb-2 flex items-center gap-2 font-bold text-slate-900"><Avatar name="B" size={22} /> Entre bénévoles</h2>
        <p>Restez bienveillant·e : ici, on partage, on s'entraide et on se remercie. Un contenu déplacé ? Utilisez « Signaler ».</p>
      </section>
    </>
  );

  const hasContent = posts.length > 0 || pinned.length > 0;

  return (
    <HubShell me={me} right={right}>
      <Composer me={me} onPosted={() => load(null, { silent: true })} />
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrer le fil">
        {SCOPES.map(s => (
          <button
            key={s.id}
            type="button"
            aria-pressed={scope === s.id}
            onClick={() => { try { localStorage.setItem(SCOPE_KEY, s.id); } catch { /* storage unavailable */ } setScope(s.id); }}
            className={`min-h-10 rounded-full px-4 text-sm font-medium ${scope === s.id ? "bg-blue-700 text-white" : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
          >{s.label}</button>
        ))}
      </div>
      {feedStatus === "loading" && <LoadingPanel label="Chargement du fil…" />}
      {feedStatus === "error" && <ErrorPanel message={feedError || "Impossible de charger le fil."} onRetry={() => load()} />}
      {feedStatus === "ready" && pinned.length > 0 && (
        <div className="space-y-4 xl:hidden">
          {pinned.map(p => <PostCard key={`pin-${p.id}`} post={p} me={me} onChanged={() => load(null, { silent: true })} />)}
        </div>
      )}
      {feedStatus === "ready" && posts.map(p => <PostCard key={p.id} post={p} me={me} onChanged={() => load(null, { silent: true })} />)}
      {feedStatus === "ready" && posts.length === 0 && scope !== "all" && (
        <EmptyPanel
          title="Aucune publication dans ce filtre."
          action={<Link href={`/${lang}/benevole/espace/amis`} className="text-sm text-blue-700 underline">Mes amis</Link>}
        />
      )}
      {feedStatus === "ready" && !hasContent && scope === "all" && (
        <EmptyPanel
          title="Aucune publication pour l'instant."
          description="Lancez la conversation : une photo de votre dernière soirée, une question à l'équipe, un merci…"
        />
      )}
      {feedStatus === "ready" && next !== null && (
        <Button variant="outline" className="w-full bg-white" onClick={() => load(next)} disabled={loadingMore}>
          {loadingMore ? <><Loader2 size={16} className="mr-2 animate-spin" aria-hidden />Chargement…</> : "Voir plus"}
        </Button>
      )}
    </HubShell>
  );
}
