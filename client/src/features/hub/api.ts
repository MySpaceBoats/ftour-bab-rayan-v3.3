import { getStoredSession } from "@/_core/authSession";
import { MAX_VIDEO_BYTES } from "./media";

// The static site and the Worker live on different origins: the hub token travels in an Authorization header (no cookie).
const apiBase = (import.meta.env.VITE_API_URL as string | undefined) || "/api/trpc";
const ORIGIN = new URL(apiBase, window.location.origin).origin;
const KEY = "hub_session";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export const getHubToken = (): string | null => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const setHubToken = (t: string | null) => { try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch { /* storage unavailable */ } };

export class HubApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export interface Member { id: number; display_name: string; bio: string; role: "member" | "moderator"; avatar_key: string | null; avatar?: string | null }
export interface Author { id: number; display_name: string; avatar: string | null }
export interface Post { id: number; body: string; kind: "post" | "announcement"; pinned: boolean; created_at: string; author: Author; like_count: number; comment_count: number; liked: boolean; media: (string | null)[] }
export interface Comment { id: number; post_id: number; body: string; created_at: string; author: Author }
export interface Report { id: number; target_type: "post" | "comment"; target_id: number; reason: string; created_at: string; reporter: string; body: string | null; target_status: string | null }
export interface AdminMember { id: number; email: string; display_name: string; role: "member" | "moderator"; status: "active" | "suspended"; created_at: string }

// opts.admin = "use the Supabase site session" (admin pages and the volunteer "Mes photos" tab), not the hub token.
export async function call<T>(method: string, path: string, opts: { body?: unknown; admin?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  // ponytail: admin calls use the stored Supabase access token as-is; tRPC refreshes it on the next admin request
  const token = opts.admin ? getStoredSession()?.accessToken : getHubToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${ORIGIN}/hub/${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  } catch {
    throw new HubApiError(0, "network", "Connexion impossible, réessayez.");
  }
  // The site's service worker answers failed GETs with a cached HTML page (200): never treat a non-JSON reply as data.
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) {
    throw new HubApiError(res.status, "bad_response", "Service indisponible, réessayez dans un instant.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status === 401 && !opts.admin && token) {
    setHubToken(null);
    window.dispatchEvent(new Event("hub:unauthorized"));
  }
  if (!res.ok) throw new HubApiError(res.status, data.error ?? "error", data.message ?? "Une erreur est survenue.");
  return data as T;
}

export const requestLogin = (email: string) => call<{ ok: true }>("POST", "login", { body: { email } });
export const getIdentity = () => call<{ complete: boolean }>("GET", "me/identity");
export const saveIdentity = (body: { first_name: string; last_name: string; phone: string; password: string }) => call<{ ok: true }>("POST", "me/identity", { body });
export const verifyLogin = (token: string) => call<{ session: string; member: Member }>("POST", "verify", { body: { token } });
export const loginWithPassword = (email: string, password: string) => call<{ session: string; member: Member }>("POST", "login/password", { body: { email, password } });
export interface Security { has_password: boolean; recovery_email: string | null; recovery_pending: string | null }
export const getSecurity = () => call<Security>("GET", "me/security");
export const setPassword = (password: string, current?: string) => call<{ ok: true }>("PUT", "me/password", { body: { password, ...(current ? { current } : {}) } });
export const requestRecovery = (email: string) => call<{ ok: true; pending: string }>("PUT", "me/recovery", { body: { email } });
export const removeRecovery = () => call<{ ok: true }>("DELETE", "me/recovery");
export const verifyRecovery = (token: string) => call<{ ok: true; recovery_email: string }>("POST", "recovery/verify", { body: { token } });
export const forgotPassword = (email: string) => call<{ ok: true }>("POST", "password/forgot", { body: { email } });
export const resetPassword = (token: string, password: string) => call<{ session: string; member: Member }>("POST", "password/reset", { body: { token, password } });
export type NotifType = "like" | "comment" | "gallery" | "announcement" | "volunteer";
export interface HubNotification { id: number; type: NotifType; title: string; body: string; link: string | null; created_at: string; read: boolean }
export type NotifPrefs = Record<NotifType, boolean>;
export const getNotifications = (cursor?: number | null) => call<{ notifications: HubNotification[]; nextCursor: number | null }>("GET", `notifications${cursor ? `?cursor=${cursor}` : ""}`);
export const unreadSummary = () => call<{ unread: number; friend_requests?: number }>("GET", "notifications/unread");
export const unreadNotifications = () => unreadSummary().then(r => r.unread);
export const pendingFriendRequests = () => unreadSummary().then(r => r.friend_requests ?? 0);
export const markNotificationsRead = (ids?: number[]) => call<{ unread: number }>("POST", "notifications/read", { body: ids ? { ids } : {} }).then(r => r.unread);
export const getNotifPrefs = () => call<{ prefs: NotifPrefs }>("GET", "notifications/prefs").then(r => r.prefs);
export const setNotifPrefs = (prefs: Partial<NotifPrefs>) => call<{ prefs: NotifPrefs }>("PUT", "notifications/prefs", { body: prefs }).then(r => r.prefs);
export const getMe = () => call<{ member: Member }>("GET", "me").then(r => r.member);
export const updateMe = (b: { display_name?: string; bio?: string; avatar_key?: string | null }) => call<{ member: Member }>("PUT", "me", { body: b }).then(r => r.member);
export const logout = () => call<{ ok: true }>("POST", "logout").finally(() => setHubToken(null));
export type FeedScope = "all" | "friends" | "following" | "favorites";
export const getFeed = (cursor: number | null, scope: FeedScope = "all") => {
  const qs = new URLSearchParams();
  if (cursor) qs.set("cursor", String(cursor));
  if (scope !== "all") qs.set("scope", scope);
  const s = qs.toString();
  return call<{ pinned: Post[]; posts: Post[]; nextCursor: number | null }>("GET", `feed${s ? `?${s}` : ""}`);
};
export const createPost = (body: string, media: string[], site = false) => call<{ id: number }>("POST", site ? "volunteer/posts" : "posts", { body: { body, media }, admin: site });
export const toggleLike = (id: number) => call<{ liked: boolean; count: number }>("POST", `posts/${id}/like`);
export const getComments = (id: number) => call<{ comments: Comment[] }>("GET", `posts/${id}/comments`).then(r => r.comments);
export const addComment = (id: number, body: string) => call<{ id: number }>("POST", `posts/${id}/comments`, { body: { body } });
export const removePost = (id: number) => call<{ ok: true }>("DELETE", `posts/${id}`);
export const removeComment = (id: number) => call<{ ok: true }>("DELETE", `comments/${id}`);
export const report = (type: "post" | "comment", id: number, reason: string) => call<{ ok: true }>("POST", "report", { body: { type, id, reason } });

/** Uploads one image to R2 through a signed URL; returns the bucket-relative path to send with the post. */
export const uploadImage = (file: File): Promise<string> => upload(file, false);
/** Photos and videos (the composers). */
export const uploadMedia = (file: File): Promise<string> => upload(file, false);
/** Same upload with the Supabase site session (volunteer "Mes photos" tab). */
export const uploadSiteImage = (file: File): Promise<string> => upload(file, true);

/** Album photos get their own file prefix server-side. */
export const uploadAlbumImage = (file: File): Promise<string> => upload(file, false, "album");

async function upload(file: File, site: boolean, purpose?: "album"): Promise<string> {
  const video = file.type.startsWith("video/");
  if (file.size > (video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) throw new HubApiError(0, "too_large", video ? "Vidéo trop lourde (50 Mo max)." : "Image trop lourde (8 Mo max).");
  const { path, uploadUrl } = await call<{ path: string; uploadUrl: string }>("POST", site ? "volunteer/media" : "media", { body: { contentType: file.type, purpose }, admin: site });
  const res = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  if (!res.ok) throw new HubApiError(res.status, "upload", "Envoi du fichier impossible.");
  return path;
}

export type GalleryStatus = "draft" | "published" | "rejected" | null;
export interface Photo { path: string; url: string | null; post_id: number; created_at: string; gallery_status: GalleryStatus }
export const proposePhoto = (path: string) => call<{ gallery_photo_id: string }>("POST", "volunteer/photos/propose", { admin: true, body: { path } });
export const getMyPhotos = () => call<{ photos: Photo[] }>("GET", "volunteer/photos", { admin: true }).then(r => r.photos);

export const getMember = (id: number) => call<{ member: Member; photos: Photo[] }>("GET", `members/${id}`);

export const adminReports = () => call<{ reports: Report[] }>("GET", "admin/reports", { admin: true }).then(r => r.reports);
export const adminDismiss = (id: number) => call<{ ok: true }>("POST", `admin/reports/${id}/dismiss`, { admin: true });
export const adminHide = (type: "post" | "comment", id: number) => call<{ ok: true }>("POST", "admin/hide", { admin: true, body: { type, id } });
export interface ModerationItem {
  id: number; target_type: "post" | "comment"; target_id: number; rule: string | null; confidence: number | null; reason: string | null;
  action: "hidden" | "flagged" | "restored" | "error"; created_at: string; reviewed_at: string | null; author: string; excerpt: string | null;
}
export const adminModeration = (filter: "review" | "all") => call<{ items: ModerationItem[] }>("GET", `admin/moderation?filter=${filter}`, { admin: true }).then(r => r.items);
export const adminModerationRestore = (id: number) => call<{ ok: true }>("POST", `admin/moderation/${id}/restore`, { admin: true });
export const adminModerationConfirm = (id: number) => call<{ ok: true }>("POST", `admin/moderation/${id}/confirm`, { admin: true });
export const adminAnnounce = (body: string, pinned: boolean) => call<{ id: number }>("POST", "admin/posts", { admin: true, body: { body, pinned } });
export const adminMembers = () => call<{ members: AdminMember[] }>("GET", "admin/members", { admin: true }).then(r => r.members);
export const adminUpdateMember = (id: number, b: { status?: "active" | "suspended"; role?: "member" | "moderator" }) => call<{ ok: true }>("PUT", `admin/members/${id}`, { admin: true, body: b });
