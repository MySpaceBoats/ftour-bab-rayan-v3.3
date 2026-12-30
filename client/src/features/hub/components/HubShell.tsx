import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { BedDouble, Briefcase, CalendarDays, Home, Images, LogOut, Mail, MessagesSquare, Newspaper, Store, User, Users } from "lucide-react";
import { useI18n } from "@/i18n";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import AssistantWidget from "../assistant/AssistantWidget";
import * as hub from "../api";
import Avatar from "./Avatar";
import NotificationBell from "./NotificationBell";
import * as proApi from "../pro/pro-api";
import { useChat } from "../messenger/useChat";

/** Dedicated app frame for the volunteer space: top bar, side columns (desktop), tab bar (mobile). */
export default function HubShell({ me, right, children }: { me: hub.Member; right?: ReactNode; children: ReactNode }) {
  const { lang } = useI18n();
  const [path] = useLocation();
  const base = `/${lang}/benevole/espace`;
  const feed = base;
  const market = `${base}/marketplace`;
  const messages = `${base}/messages`;
  const profile = `${base}/profil`;
  const stay = `${base}/hebergement`;
  const meetup = `${base}/meetup`;
  const salons = `${base}/salons`;
  const pro = `${base}/pro`;
  const albums = `${base}/albums`;
  // ?assistant=<conversation id> (bell notification link) opens the assistant on that conversation
  const [aiConv] = useState(() => Number(new URLSearchParams(window.location.search).get("assistant")) || null);
  const [aiOpen, setAiOpen] = useState(aiConv !== null);
  const [unread, setUnread] = useState(0);
  const [notifUnread, setNotifUnread] = useState(0);
  const [friendReq, setFriendReq] = useState(0);
  const friends = `${base}/amis`;
  const tick = useCallback(() => {
    // one badge: Pro + Marketplace + Séjours messages
    proApi.unreadCount().then(setUnread).catch(() => undefined);
    // single request per tick: feeds both the bell and the friend-request badge
    hub.unreadSummary().then(r => { setNotifUnread(r.unread); setFriendReq(r.friend_requests ?? 0); }).catch(() => undefined);
  }, []);
  // FriendsPage fires this after accept/decline so the badge updates without extra polling
  useEffect(() => {
    const refresh = () => { hub.unreadSummary().then(r => setFriendReq(r.friend_requests ?? 0)).catch(() => undefined); };
    window.addEventListener("hub:friends-changed", refresh);
    return () => window.removeEventListener("hub:friends-changed", refresh);
  }, []);
  // the socket pushes new messages instantly; polling every 30 s is the fallback
  useChat(e => { if (e.type === "message") tick(); });
  useEffect(() => {
    tick();
    const t = setInterval(() => { if (!document.hidden) tick(); }, 30_000);
    return () => clearInterval(t);
  }, [tick]);
  const logout = async () => {
    await hub.logout().catch(() => undefined);
    window.location.assign(base);
  };
  const link = "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100";
  const activeLink = `${link} bg-blue-50 font-semibold text-blue-800 hover:bg-blue-50`;
  const tab = "flex flex-col items-center gap-0.5 py-2";
  const activeTab = `${tab} font-semibold text-blue-800`;

  // The feed link must stay exact, otherwise it would also match every nested route.
  const isFeed = path === feed || path === `${feed}/`;
  const isMessages = path.startsWith(messages);
  const isMarket = path.startsWith(market);
  const isStay = path.startsWith(stay);
  const isMeetup = path === meetup || path.startsWith(`${meetup}/`);
  const isSalon = path === salons || path.startsWith(`${salons}/`);
  // "/pro" is also a prefix of "/profil": require a path boundary.
  const isPro = path === pro || path.startsWith(`${pro}/`);
  const isProfile = path.startsWith(profile);
  const isAlbums = path === albums || path.startsWith(`${albums}/`);
  const isFriends = path === friends || path.startsWith(`${friends}/`);

  const navLinks = [
    { href: feed, label: "Fil d'actualité", short: "Fil", icon: <Newspaper size={18} aria-hidden />, active: isFeed, badge: 0, badgeLabel: "" },
    { href: market, label: "Marketplace", short: "Market", icon: <Store size={18} aria-hidden />, active: isMarket, badge: 0, badgeLabel: "" },
    { href: pro, label: "Offre d'emploi", short: "Emplois", icon: <Briefcase size={18} aria-hidden />, active: isPro, badge: 0, badgeLabel: "" },
    { href: stay, label: "Hébergement", short: "Logement", icon: <BedDouble size={18} aria-hidden />, active: isStay, badge: 0, badgeLabel: "" },
    { href: meetup, label: "Meetup", short: "Meetup", icon: <CalendarDays size={18} aria-hidden />, active: isMeetup, badge: 0, badgeLabel: "" },
    { href: salons, label: "Salons", short: "Salons", icon: <MessagesSquare size={18} aria-hidden />, active: isSalon, badge: 0, badgeLabel: "" },
    { href: albums, label: "Albums", short: "Albums", icon: <Images size={18} aria-hidden />, active: isAlbums, badge: 0, badgeLabel: "", desktopOnly: true },
    { href: messages, label: "Messages", short: "Messages", icon: <Mail size={18} aria-hidden />, active: isMessages, badge: unread, badgeLabel: "messages non lus" },
    { href: friends, label: "Amis", short: "Amis", icon: <Users size={18} aria-hidden />, active: isFriends, badge: friendReq, badgeLabel: "demandes d'ami", desktopOnly: true },
    { href: profile, label: "Mon profil", short: "Profil", icon: <User size={18} aria-hidden />, active: isProfile, badge: 0, badgeLabel: "" },
  ] as { href: string; label: string; short: string; icon: ReactNode; active: boolean; badge: number; badgeLabel: string; desktopOnly?: boolean }[];

  return (
    // The hub is a light app frame (bg-slate-100 + white cards) inside an app themed dark olive.
    // data-theme="light" switches the shadcn tokens for this subtree, and text-slate-900 replaces
    // the inherited cream foreground that made inputs, placeholders and outline buttons invisible.
    <div data-theme="light" className="min-h-screen bg-slate-100 pb-16 text-slate-900 lg:pb-0">
      <a
        href="#hub-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-blue-800 focus:shadow-lg"
      >
        Aller au contenu
      </a>
      <header className="sticky top-0 z-40 bg-blue-800 text-white shadow">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
          <Link href={feed} className="flex items-center gap-2 font-bold">
            <img src="/logo-bab-rayan.svg" alt="" className="h-8 w-8 rounded bg-white p-0.5" />
            Espace bénévole
          </Link>
          <div className="flex items-center gap-1">
          <NotificationBell unread={notifUnread} onChange={setNotifUnread} />
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Menu du compte de ${me.display_name}`}
              className="flex cursor-pointer items-center gap-2 rounded-lg p-1 hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <span className="hidden text-sm sm:inline">{me.display_name}</span>
              <Avatar name={me.display_name} src={me.avatar} size={36} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="truncate">{me.display_name}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href={profile} className="cursor-pointer">Mon profil</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href={albums} className="cursor-pointer" aria-current={isAlbums ? "page" : undefined}>Albums photo</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href={friends} className="cursor-pointer" aria-current={isFriends ? "page" : undefined}>
                  Mes amis{friendReq > 0 ? ` (${friendReq})` : ""}
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href={messages} className="cursor-pointer" aria-current={isMessages ? "page" : undefined}>
                  Mes messages{unread > 0 ? ` (${unread})` : ""}
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAiOpen(true)} className="cursor-pointer">Assistant IA</DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href={`/${lang}/reglement`} className="cursor-pointer">Règlement</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href={`/${lang}`} className="cursor-pointer">Retour au site</Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={logout} className="cursor-pointer">
                <LogOut size={16} aria-hidden /> Se déconnecter
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-6xl gap-4 px-3 py-4 lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)_300px]">
        <aside className="hidden lg:block">
          <div className="sticky top-[72px] space-y-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4 text-center shadow-sm">
              <div className="flex justify-center"><Avatar name={me.display_name} src={me.avatar} size={72} /></div>
              <p className="mt-2 font-semibold text-slate-900">{me.display_name}</p>
              {me.bio && <p className="mt-1 text-sm text-slate-600 break-words">{me.bio}</p>}
            </div>
            <nav className="rounded-xl border border-slate-200 bg-white p-2 shadow-sm" aria-label="Navigation de l'espace">
              {navLinks.map(l => (
                <Link key={l.href} href={l.href} className={l.active ? activeLink : link} aria-current={l.active ? "page" : undefined}>
                  {l.icon} {l.label}
                  {!!l.badge && l.badge > 0 && (
                    <span className="ml-auto rounded-full bg-blue-700 px-2 text-xs font-semibold text-white" aria-label={`${l.badge} ${l.badgeLabel}`}>{l.badge}</span>
                  )}
                </Link>
              ))}
              <Link href={`/${lang}`} className={link}><Home size={18} aria-hidden /> Retour au site</Link>
              <button type="button" onClick={logout} className={`${link} w-full`}><LogOut size={18} aria-hidden /> Se déconnecter</button>
            </nav>
          </div>
        </aside>

        <main id="hub-main" className="min-w-0 space-y-4">{children}</main>

        {right && <aside className="hidden xl:block"><div className="sticky top-[72px] space-y-3">{right}</div></aside>}
      </div>

      <AssistantWidget open={aiOpen} onOpenChange={setAiOpen} conversationId={aiConv} />

      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-8 border-t border-slate-200 bg-white text-[11px] text-slate-700 lg:hidden" aria-label="Navigation mobile">
        {navLinks.filter(l => !l.desktopOnly).map(l => (
          <Link key={l.href} href={l.href} className={l.active ? activeTab : tab} aria-current={l.active ? "page" : undefined}>
            <span className="relative">
              {l.icon}
              {!!l.badge && l.badge > 0 && <span className="absolute -right-2 -top-1 h-2.5 w-2.5 rounded-full bg-blue-600" aria-hidden />}
            </span>
            {l.short}
            {!!l.badge && l.badge > 0 && <span className="sr-only">{l.badge} {l.badgeLabel}</span>}
          </Link>
        ))}
      </nav>
    </div>
  );
}
