/**
 * Volunteer hub data layer on Cloudflare D1 (tables hub_*). No HTTP / Supabase imports: testable with a fake D1.
 * Time is always passed in (nowMs): the Worker freezes Date at module load.
 */
import type { D1Like } from "./gallery-d1";
import { isVideoKey } from "./media-r2";

export type HubErrorCode = "unauthorized" | "forbidden" | "not_found" | "invalid" | "rate_limited" | "conflict";
export class HubError extends Error {
  constructor(public code: HubErrorCode, message: string) { super(message); }
}

export const LOGIN_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const LIMITS = { postsPerHour: 10, commentsPerHour: 30, uploadsPerHour: 100, loginsPerHour: 3, post: 2000, comment: 500, media: 4, reason: 300, name: 40, bio: 300 };
export const TEAM_EMAIL = "equipe@hub.ftourbabrayan.ma"; // never a volunteer email: cannot log in

export interface MemberRow { id: number; email: string; display_name: string; avatar_key: string | null; bio: string; role: "member" | "moderator"; status: "active" | "suspended"; created_at: string }
export type MemberView = Omit<MemberRow, "email" | "status" | "created_at">;

export const iso = (ms: number) => new Date(ms).toISOString();
const normEmail = (e: string) => e.trim().toLowerCase();

export async function sha256Hex(s: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
export function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32))).map(b => b.toString(16).padStart(2, "0")).join("");
}
export function memberView(m: MemberRow): MemberView {
  return { id: m.id, display_name: m.display_name, avatar_key: m.avatar_key, bio: m.bio, role: m.role };
}

/**
 * Accès à l'espace : bénévole confirmé ou présent, inscrit PENDANT un mois de Ramadan, ou invité (table hub_guests) (created_at entre le premier et le dernier jour d'une édition
 * dans t_ramadan_days). `emailExpr` = l'expression SQL de l'email à tester (ex. "m.email" ou "?"). Source unique : session, login, notifications.
 */
export const eligibleVolunteerSql = (emailExpr: string) =>
  `${emailExpr} IN (SELECT lower(email) FROM hub_guests UNION ALL SELECT lower(v.email) FROM t_volunteers v WHERE v.status IN ('confirmed','present') AND EXISTS (SELECT 1 FROM (SELECT MIN(substr(date,1,10)) AS s, MAX(substr(date,1,10)) AS e FROM t_ramadan_days GROUP BY edition) r WHERE substr(v.created_at,1,10) BETWEEN r.s AND r.e))`;

export async function isEligible(d: D1Like, email: string): Promise<boolean> {
  const r = await d.prepare(`SELECT ${eligibleVolunteerSql("?")} AS ok`).bind(normEmail(email)).first<{ ok: number }>();
  return !!r?.ok;
}

export async function canRequestLogin(d: D1Like, email: string, nowMs: number): Promise<boolean> {
  const r = await d.prepare("SELECT COUNT(*) AS n FROM hub_login_tokens WHERE email = ? AND created_at > ?").bind(normEmail(email), iso(nowMs - HOUR_MS)).first<{ n: number }>();
  return (r?.n ?? 0) < LIMITS.loginsPerHour;
}

export async function createLoginToken(d: D1Like, email: string, nowMs: number): Promise<string> {
  const raw = randomToken();
  await d.prepare("DELETE FROM hub_login_tokens WHERE expires_at < ?").bind(iso(nowMs - HOUR_MS)).run();
  await d.prepare("INSERT INTO hub_login_tokens (token_hash, email, created_at, expires_at) VALUES (?,?,?,?)")
    .bind(await sha256Hex(raw), normEmail(email), iso(nowMs), iso(nowMs + LOGIN_TTL_MS)).run();
  return raw;
}

export async function upsertMember(d: D1Like, email: string, onCreated?: (m: MemberRow) => void): Promise<MemberRow> {
  const e = normEmail(email);
  const existing = await d.prepare("SELECT * FROM hub_members WHERE email = ?").bind(e).first<MemberRow>();
  if (existing) return existing;
  const v = await d.prepare("SELECT first_name, last_name FROM t_volunteers WHERE lower(email) = ? ORDER BY id LIMIT 1").bind(e).first<{ first_name: string; last_name: string }>();
  const name = v ? `${v.first_name} ${String(v.last_name ?? "").charAt(0)}.`.trim() : e.split("@")[0];
  const row = await d.prepare("INSERT INTO hub_members (email, display_name) VALUES (?,?) ON CONFLICT(email) DO UPDATE SET email = excluded.email RETURNING *")
    .bind(e, name.slice(0, LIMITS.name)).first<MemberRow>();
  onCreated?.(row!);
  return row!;
}

export async function openSession(d: D1Like, loginToken: string, nowMs: number, onCreated?: (m: MemberRow) => void): Promise<{ session: string; member: MemberView }> {
  const used = await d.prepare("UPDATE hub_login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email")
    .bind(iso(nowMs), await sha256Hex(loginToken), iso(nowMs)).first<{ email: string }>();
  if (!used) throw new HubError("unauthorized", "Lien invalide ou expiré");
  if (!(await isEligible(d, used.email))) throw new HubError("forbidden", "Accès réservé aux bénévoles confirmés");
  const member = await upsertMember(d, used.email, onCreated);
  if (member.status !== "active") throw new HubError("forbidden", "Compte suspendu");
  return createSession(d, member, nowMs);
}

export async function createSession(d: D1Like, member: MemberRow, nowMs: number): Promise<{ session: string; member: MemberView }> {
  const session = randomToken();
  await d.prepare("INSERT INTO hub_sessions (token_hash, member_id, expires_at) VALUES (?,?,?)")
    .bind(await sha256Hex(session), member.id, iso(nowMs + SESSION_TTL_MS)).run();
  return { session, member: memberView(member) };
}

export async function getSession(d: D1Like, sessionToken: string, nowMs: number): Promise<MemberRow | null> {
  if (!sessionToken) return null;
  return d.prepare(
    "SELECT m.* FROM hub_sessions s JOIN hub_members m ON m.id = s.member_id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND m.status = 'active' AND " + eligibleVolunteerSql("m.email"),
  ).bind(await sha256Hex(sessionToken), iso(nowMs)).first<MemberRow>();
}

export async function revokeSession(d: D1Like, sessionToken: string, nowMs: number): Promise<void> {
  await d.prepare("UPDATE hub_sessions SET revoked_at = ? WHERE token_hash = ?").bind(iso(nowMs), await sha256Hex(sessionToken)).run();
}

export async function updateProfile(d: D1Like, member: MemberRow, input: { display_name?: string; bio?: string; avatar_key?: string | null }): Promise<MemberView> {
  const name = input.display_name === undefined ? member.display_name : input.display_name.trim();
  const bio = input.bio === undefined ? member.bio : input.bio.trim();
  const avatar = input.avatar_key === undefined ? member.avatar_key : input.avatar_key;
  if (name.length < 1 || name.length > LIMITS.name) throw new HubError("invalid", "Nom invalide (1 à 40 caractères)");
  if (bio.length > LIMITS.bio) throw new HubError("invalid", "Bio trop longue (300 caractères max)");
  if (avatar != null && !isOwnImage(member.id, avatar)) throw new HubError("invalid", "Photo invalide");
  const row = await d.prepare("UPDATE hub_members SET display_name = ?, bio = ?, avatar_key = ? WHERE id = ? RETURNING *")
    .bind(name, bio, avatar, member.id).first<MemberRow>();
  return memberView(row!);
}

/** A bucket-relative media path must be "<memberId>/<file>" with no traversal. */
export function isOwnPath(memberId: number, path: string): boolean {
  return typeof path === "string" && !path.includes("..") && /^\d+\/[\w.\-]+$/.test(path) && path.startsWith(`${memberId}/`);
}

/** Photos only (listings, avatars, meetup covers): the member's own path, and never a video. */
export const isOwnImage = (memberId: number, path: string): boolean => isOwnPath(memberId, path) && !isVideoKey(path);

/** A post carries 0..maxImages images, OR exactly one video and nothing else. Every path must be the member's own. */
export function checkMedia(memberId: number, media: string[], maxImages: number): void {
  if (!media.every(p => isOwnPath(memberId, p))) throw new HubError("invalid", "Médias invalides");
  const videos = media.filter(isVideoKey).length;
  if (videos > 0 && media.length > 1) throw new HubError("invalid", "Une vidéo se publie seule (sans autre média)");
  if (videos === 0 && media.length > maxImages) throw new HubError("invalid", `Photos invalides (${maxImages} max)`);
}

// ---- member photos ------------------------------------------------------

/** Public view of an active member (never the email). The team account is not a profile. */
export async function publicMember(d: D1Like, id: number): Promise<MemberView> {
  const row = await d.prepare("SELECT * FROM hub_members WHERE id = ? AND status = 'active' AND email <> ?").bind(id, TEAM_EMAIL).first<MemberRow>();
  if (!row) throw new HubError("not_found", "Membre introuvable");
  return memberView(row);
}

export type GalleryProposalStatus = "draft" | "published" | "rejected" | null;
export interface PhotoView { path: string; post_id: number; created_at: string; gallery_status: GalleryProposalStatus }

/** Photos = hub_post_media of the member's visible posts (so photos posted from the Hub composer count too). */
export async function memberPhotos(d: D1Like, memberId: number): Promise<PhotoView[]> {
  // gallery_status: no proposal -> NULL; copy in progress -> draft; else the gallery row status (row deleted by admin = rejected)
  const { results } = await d.prepare(
    `SELECT pm.r2_key AS path, p.id AS post_id, p.created_at,
       CASE WHEN gp.r2_key IS NULL THEN NULL WHEN gp.gallery_photo_id IS NULL THEN 'draft' ELSE COALESCE(g.status, 'rejected') END AS gallery_status
     FROM hub_post_media pm JOIN hub_posts p ON p.id = pm.post_id
     LEFT JOIN hub_gallery_proposals gp ON gp.r2_key = pm.r2_key
     LEFT JOIN gallery_photos g ON g.id = gp.gallery_photo_id
     WHERE p.member_id = ? AND p.status = 'visible' AND pm.r2_key NOT LIKE '%.mp4' AND pm.r2_key NOT LIKE '%.webm' AND pm.r2_key NOT LIKE '%.mov'
     ORDER BY p.id DESC, pm.position ASC LIMIT 200`,
  ).bind(memberId).all<PhotoView>();
  return results;
}

/**
 * Proposes one of the member's shared photos to the public gallery. `publish` (injected: R2 copy + draft gallery row)
 * returns the new gallery photo id. One proposal per photo (PRIMARY KEY claim, released if publish fails).
 */
export async function proposeToGallery(d: D1Like, member: MemberRow, path: string, nowMs: number, publish: (caption: string) => Promise<string>): Promise<{ gallery_photo_id: string }> {
  if (!isOwnPath(member.id, path) || isVideoKey(path)) throw new HubError("invalid", "Photo invalide");
  const post = await d.prepare(
    "SELECT p.body FROM hub_post_media pm JOIN hub_posts p ON p.id = pm.post_id WHERE pm.r2_key = ? AND p.member_id = ? AND p.status = 'visible' LIMIT 1",
  ).bind(path, member.id).first<{ body: string }>();
  if (!post) throw new HubError("not_found", "Photo introuvable");
  const claim = await d.prepare("INSERT INTO hub_gallery_proposals (r2_key, member_id, created_at) VALUES (?,?,?) ON CONFLICT(r2_key) DO NOTHING RETURNING r2_key")
    .bind(path, member.id, iso(nowMs)).first();
  if (!claim) throw new HubError("invalid", "Photo déjà proposée à la galerie");
  try {
    const gallery_photo_id = await publish(post.body);
    await d.prepare("UPDATE hub_gallery_proposals SET gallery_photo_id = ? WHERE r2_key = ?").bind(gallery_photo_id, path).run();
    return { gallery_photo_id };
  } catch (e) {
    await d.prepare("DELETE FROM hub_gallery_proposals WHERE r2_key = ?").bind(path).run();
    throw e;
  }
}

// ---- posts / feed / likes / comments -------------------------------------

export interface PostView {
  id: number; body: string; kind: "post" | "announcement"; pinned: boolean; created_at: string;
  author: { id: number; display_name: string; avatar_key: string | null };
  like_count: number; comment_count: number; liked: boolean; media: string[];
}
export interface CommentView { id: number; post_id: number; body: string; created_at: string; author: { id: number; display_name: string; avatar_key: string | null } }

async function countSince(d: D1Like, table: "hub_posts" | "hub_comments" | "hub_uploads", memberId: number, nowMs: number): Promise<number> {
  const r = await d.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE member_id = ? AND created_at > ?`).bind(memberId, iso(nowMs - HOUR_MS)).first<{ n: number }>();
  return r?.n ?? 0;
}

export function cleanBody(raw: unknown, max: number, label: string): string {
  const body = typeof raw === "string" ? raw.trim() : "";
  if (body.length < 1 || body.length > max) throw new HubError("invalid", `${label} invalide (1 à ${max} caractères)`);
  return body;
}

export async function recordUpload(d: D1Like, memberId: number, nowMs: number): Promise<void> {
  if ((await countSince(d, "hub_uploads", memberId, nowMs)) >= LIMITS.uploadsPerHour) throw new HubError("rate_limited", "Trop de photos envoyées, réessayez plus tard");
  await d.prepare("INSERT INTO hub_uploads (member_id, created_at) VALUES (?,?)").bind(memberId, iso(nowMs)).run();
}

export async function createPost(d: D1Like, member: MemberRow, input: { body: string; mediaPaths?: string[] }, nowMs: number): Promise<{ id: number }> {
  const body = cleanBody(input.body, LIMITS.post, "Message");
  const media = input.mediaPaths ?? [];
  checkMedia(member.id, media, LIMITS.media);
  if ((await countSince(d, "hub_posts", member.id, nowMs)) >= LIMITS.postsPerHour) throw new HubError("rate_limited", "Trop de publications, réessayez plus tard");
  // ponytail: post then media are two statements (not atomic); a failed media insert leaves a text-only post
  const row = await d.prepare("INSERT INTO hub_posts (member_id, body, created_at) VALUES (?,?,?) RETURNING id").bind(member.id, body, iso(nowMs)).first<{ id: number }>();
  if (media.length) await d.batch(media.map((p, i) => d.prepare("INSERT INTO hub_post_media (post_id, r2_key, position) VALUES (?,?,?)").bind(row!.id, p, i)));
  return { id: row!.id };
}

export const FEED_SCOPES = ["all", "friends", "following", "favorites"] as const;
export type FeedScope = (typeof FEED_SCOPES)[number];
// Driven from the small followed/friend set (IN subquery) so reads do not grow with total posts.
const FOLLOWED = "AND p.member_id IN (SELECT followee_id FROM hub_follows WHERE follower_id = ?";
const SCOPE_SQL: Record<FeedScope, string> = {
  all: "",
  friends: "AND p.member_id IN (SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END FROM hub_friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?))",
  following: `${FOLLOWED})`,
  favorites: `${FOLLOWED} AND favorite = 1)`,
};

async function loadPosts(d: D1Like, viewerId: number, pinned: 0 | 1, cursor: number | null, limit: number, scope: FeedScope = "all"): Promise<PostView[]> {
  const { results } = await d.prepare(
    `SELECT p.id, p.body, p.kind, p.pinned, p.created_at, m.id AS author_id, m.display_name AS author_name, m.avatar_key AS author_avatar,
       (SELECT COUNT(*) FROM hub_likes l WHERE l.post_id = p.id) AS like_count,
       (SELECT COUNT(*) FROM hub_comments c WHERE c.post_id = p.id AND c.status = 'visible') AS comment_count,
       EXISTS(SELECT 1 FROM hub_likes l WHERE l.post_id = p.id AND l.member_id = ?) AS liked
     FROM hub_posts p ${scope === "all" ? "" : "INDEXED BY idx_hub_posts_member_feed"} JOIN hub_members m ON m.id = p.member_id
     WHERE p.status = 'visible' AND p.pinned = ? AND (? IS NULL OR p.id < ?) ${SCOPE_SQL[scope]}
     ORDER BY p.id DESC LIMIT ?`,
  ).bind(viewerId, pinned, cursor, cursor, ...(scope === "friends" ? [viewerId, viewerId, viewerId] : scope === "all" ? [] : [viewerId]), limit).all<any>();
  const posts: PostView[] = results.map(r => ({
    id: r.id, body: r.body, kind: r.kind, pinned: Boolean(r.pinned), created_at: r.created_at,
    author: { id: r.author_id, display_name: r.author_name, avatar_key: r.author_avatar },
    like_count: r.like_count, comment_count: r.comment_count, liked: Boolean(r.liked), media: [],
  }));
  if (posts.length) {
    const ids = posts.map(p => p.id);
    const m = await d.prepare(`SELECT post_id, r2_key FROM hub_post_media WHERE post_id IN (${ids.map(() => "?").join(",")}) ORDER BY post_id, position`).bind(...ids).all<{ post_id: number; r2_key: string }>();
    for (const row of m.results) posts.find(p => p.id === row.post_id)!.media.push(row.r2_key);
  }
  return posts;
}

export async function feed(d: D1Like, viewerId: number, cursor: number | null = null, limit = 20, scope: FeedScope = "all") {
  const lim = Math.min(Math.max(Math.trunc(limit) || 20, 1), 50);
  const pinned = cursor == null ? await loadPosts(d, viewerId, 1, null, 5) : [];
  const rows = await loadPosts(d, viewerId, 0, cursor, lim + 1, scope);
  const posts = rows.slice(0, lim);
  return { pinned, posts, nextCursor: rows.length > lim ? posts[posts.length - 1].id : null };
}

async function visiblePost(d: D1Like, postId: number): Promise<void> {
  if (!(await d.prepare("SELECT 1 AS ok FROM hub_posts WHERE id = ? AND status = 'visible'").bind(postId).first())) throw new HubError("not_found", "Publication introuvable");
}

export async function toggleLike(d: D1Like, memberId: number, postId: number): Promise<{ liked: boolean; count: number }> {
  await visiblePost(d, postId);
  const removed = await d.prepare("DELETE FROM hub_likes WHERE post_id = ? AND member_id = ? RETURNING 1 AS x").bind(postId, memberId).first();
  if (!removed) await d.prepare("INSERT OR IGNORE INTO hub_likes (post_id, member_id) VALUES (?,?)").bind(postId, memberId).run();
  const c = await d.prepare("SELECT COUNT(*) AS n FROM hub_likes WHERE post_id = ?").bind(postId).first<{ n: number }>();
  return { liked: !removed, count: c?.n ?? 0 };
}

export async function addComment(d: D1Like, member: MemberRow, postId: number, rawBody: string, nowMs: number): Promise<{ id: number }> {
  const body = cleanBody(rawBody, LIMITS.comment, "Commentaire");
  await visiblePost(d, postId);
  if ((await countSince(d, "hub_comments", member.id, nowMs)) >= LIMITS.commentsPerHour) throw new HubError("rate_limited", "Trop de commentaires, réessayez plus tard");
  const row = await d.prepare("INSERT INTO hub_comments (post_id, member_id, body, created_at) VALUES (?,?,?,?) RETURNING id").bind(postId, member.id, body, iso(nowMs)).first<{ id: number }>();
  return { id: row!.id };
}

export async function listComments(d: D1Like, postId: number): Promise<CommentView[]> {
  await visiblePost(d, postId);
  const { results } = await d.prepare(
    `SELECT c.id, c.post_id, c.body, c.created_at, m.id AS author_id, m.display_name AS author_name, m.avatar_key AS author_avatar
     FROM hub_comments c JOIN hub_members m ON m.id = c.member_id WHERE c.post_id = ? AND c.status = 'visible' ORDER BY c.id ASC LIMIT 200`,
  ).bind(postId).all<any>();
  return results.map(r => ({ id: r.id, post_id: r.post_id, body: r.body, created_at: r.created_at, author: { id: r.author_id, display_name: r.author_name, avatar_key: r.author_avatar } }));
}

const TABLE = { post: "hub_posts", comment: "hub_comments" } as const;
function tableFor(type: string): "hub_posts" | "hub_comments" {
  if (!Object.hasOwn(TABLE, type)) throw new HubError("invalid", "Type invalide");
  return TABLE[type as keyof typeof TABLE];
}

/** Soft delete (status = hidden). Owner or moderator. Admin hides go through hideContent (Task 3). */
export async function removeContent(d: D1Like, actor: MemberRow, type: "post" | "comment", id: number): Promise<void> {
  const t = tableFor(type);
  const row = await d.prepare(`SELECT member_id FROM ${t} WHERE id = ? AND status = 'visible'`).bind(id).first<{ member_id: number }>();
  if (!row) throw new HubError("not_found", "Contenu introuvable");
  if (row.member_id !== actor.id && actor.role !== "moderator") throw new HubError("forbidden", "Action non autorisée");
  await d.prepare(`UPDATE ${t} SET status = 'hidden' WHERE id = ?`).bind(id).run();
}

// ---- moderation / admin ---------------------------------------------------

export interface ReportView { id: number; target_type: "post" | "comment"; target_id: number; reason: string; created_at: string; reporter: string; body: string | null; target_status: string | null }
export interface AdminMemberView { id: number; email: string; display_name: string; role: string; status: string; created_at: string }

export async function reportContent(d: D1Like, member: MemberRow, type: "post" | "comment", id: number, rawReason: string): Promise<void> {
  const t = tableFor(type);
  const reason = cleanBody(rawReason, LIMITS.reason, "Motif");
  if (!(await d.prepare(`SELECT 1 AS ok FROM ${t} WHERE id = ? AND status = 'visible'`).bind(id).first())) throw new HubError("not_found", "Contenu introuvable");
  await d.prepare("INSERT OR IGNORE INTO hub_reports (target_type, target_id, member_id, reason) VALUES (?,?,?,?)").bind(type, id, member.id, reason).run();
}

export async function listReports(d: D1Like): Promise<ReportView[]> {
  const { results } = await d.prepare(
    `SELECT r.id, r.target_type, r.target_id, r.reason, r.created_at, m.display_name AS reporter,
       CASE r.target_type WHEN 'post' THEN (SELECT body FROM hub_posts WHERE id = r.target_id) ELSE (SELECT body FROM hub_comments WHERE id = r.target_id) END AS body,
       CASE r.target_type WHEN 'post' THEN (SELECT status FROM hub_posts WHERE id = r.target_id) ELSE (SELECT status FROM hub_comments WHERE id = r.target_id) END AS target_status
     FROM hub_reports r JOIN hub_members m ON m.id = r.member_id ORDER BY r.id DESC LIMIT 100`,
  ).all<ReportView>();
  return results;
}

export async function dismissReport(d: D1Like, id: number): Promise<void> {
  await d.prepare("DELETE FROM hub_reports WHERE id = ?").bind(id).run();
}

export async function hideContent(d: D1Like, type: "post" | "comment", id: number): Promise<void> {
  const t = tableFor(type);
  if (!(await d.prepare(`SELECT 1 AS ok FROM ${t} WHERE id = ?`).bind(id).first())) throw new HubError("not_found", "Contenu introuvable");
  await d.prepare(`UPDATE ${t} SET status = 'hidden' WHERE id = ?`).bind(id).run();
}

export async function teamMemberId(d: D1Like): Promise<number> {
  const row = await d.prepare("INSERT INTO hub_members (email, display_name, role) VALUES (?, 'Équipe Ftour', 'moderator') ON CONFLICT(email) DO UPDATE SET email = excluded.email RETURNING id")
    .bind(TEAM_EMAIL).first<{ id: number }>();
  return row!.id;
}

export async function postAnnouncement(d: D1Like, input: { body: string; pinned: boolean }, nowMs: number): Promise<{ id: number }> {
  const body = cleanBody(input.body, LIMITS.post, "Annonce");
  const row = await d.prepare("INSERT INTO hub_posts (member_id, body, kind, pinned, created_at) VALUES (?,?,'announcement',?,?) RETURNING id")
    .bind(await teamMemberId(d), body, input.pinned ? 1 : 0, iso(nowMs)).first<{ id: number }>();
  return { id: row!.id };
}

export async function listMembers(d: D1Like): Promise<AdminMemberView[]> {
  const { results } = await d.prepare("SELECT id, email, display_name, role, status, created_at FROM hub_members WHERE email <> ? ORDER BY id DESC LIMIT 500").bind(TEAM_EMAIL).all<AdminMemberView>();
  return results;
}

export async function adminUpdateMember(d: D1Like, id: number, input: { status?: "active" | "suspended"; role?: "member" | "moderator" }): Promise<void> {
  if (input.status !== undefined && !["active", "suspended"].includes(input.status)) throw new HubError("invalid", "Statut invalide");
  if (input.role !== undefined && !["member", "moderator"].includes(input.role)) throw new HubError("invalid", "Rôle invalide");
  const row = await d.prepare("UPDATE hub_members SET status = COALESCE(?, status), role = COALESCE(?, role) WHERE id = ? RETURNING id")
    .bind(input.status ?? null, input.role ?? null, id).first();
  if (!row) throw new HubError("not_found", "Membre introuvable");
}
