/** Member photo albums on D1 (tables hub_album*). Visibility is per photo and enforced here, never by the client. */
import type { D1Like } from "./gallery-d1";
import * as H from "./hub-d1";

export const ALBUM_LIMITS = { albumsPerHour: 10, photosPerAlbum: 500, title: 80, description: 500, page: 24 };
export const VISIBILITIES = ["public", "friends", "private"] as const;
export type Visibility = (typeof VISIBILITIES)[number];
/** Album uploads get their own file prefix: deleting a photo can then never delete a post or avatar file. */
export const ALBUM_FILE = /^\d+\/album-[\w\-]+\.(jpg|png|webp|gif)$/;

/** "viewer may see photo p of album a": one rule shared by every read. Binds the viewer id 4 times. */
const CAN_SEE = `p.status = 'visible' AND (a.member_id = ? OR p.visibility = 'public' OR (p.visibility = 'friends' AND EXISTS (
  SELECT 1 FROM hub_friendships f WHERE f.status = 'accepted' AND ((f.requester_id = a.member_id AND f.addressee_id = ?) OR (f.addressee_id = a.member_id AND f.requester_id = ?)))))
  AND (a.member_id = ? OR m.status = 'active')`;
const see = (v: number) => [v, v, v, v];

export interface AlbumRow { id: number; member_id: number; title: string; description: string; created_at: string; owner_name: string; owner_avatar: string | null; photo_count: number; cover: string | null }
export interface PhotoRow { id: number; r2_key: string; visibility: Visibility; created_at: string }

const albumSelect = `SELECT a.id, a.member_id, a.title, a.description, a.created_at, m.display_name AS owner_name, m.avatar_key AS owner_avatar,
  (SELECT COUNT(*) FROM hub_album_photos p WHERE p.album_id = a.id AND ${CAN_SEE}) AS photo_count,
  (SELECT p.r2_key FROM hub_album_photos p WHERE p.album_id = a.id AND ${CAN_SEE} ORDER BY p.id DESC LIMIT 1) AS cover
  FROM hub_albums a JOIN hub_members m ON m.id = a.member_id WHERE a.status = 'visible'`;
/** An album exists for a viewer only if they own it or can see at least one of its photos. */
const listed = (where: string) => `SELECT * FROM (${albumSelect} ${where}) WHERE (member_id = ? OR photo_count > 0)`;

export async function listAlbums(d: D1Like, viewer: number, o: { mine?: boolean; cursor?: number | null }): Promise<{ albums: AlbumRow[]; nextCursor: number | null }> {
  const { results } = await d.prepare(`${listed("AND (? IS NULL OR a.id < ?) AND (? = 0 OR a.member_id = ?)")} ORDER BY id DESC LIMIT ?`)
    .bind(...see(viewer), ...see(viewer), o.cursor ?? null, o.cursor ?? null, o.mine ? 1 : 0, viewer, viewer, ALBUM_LIMITS.page + 1).all<AlbumRow>();
  const albums = results.slice(0, ALBUM_LIMITS.page);
  return { albums, nextCursor: results.length > ALBUM_LIMITS.page ? albums[albums.length - 1].id : null };
}

export async function getAlbum(d: D1Like, viewer: number, albumId: number): Promise<{ album: AlbumRow; photos: PhotoRow[] }> {
  const album = await d.prepare(listed("AND a.id = ?")).bind(...see(viewer), ...see(viewer), albumId, viewer).first<AlbumRow>();
  if (!album) throw new H.HubError("not_found", "Album introuvable");
  const { results } = await d.prepare(
    `SELECT p.id, p.r2_key, p.visibility, p.created_at FROM hub_album_photos p JOIN hub_albums a ON a.id = p.album_id JOIN hub_members m ON m.id = a.member_id
     WHERE p.album_id = ? AND ${CAN_SEE} ORDER BY p.id DESC LIMIT ${ALBUM_LIMITS.photosPerAlbum}`,
  ).bind(albumId, ...see(viewer)).all<PhotoRow>();
  return { album, photos: results };
}

export async function createAlbum(d: D1Like, me: H.MemberRow, input: Record<string, unknown>, nowMs: number): Promise<{ id: number }> {
  const title = H.cleanBody(input.title, ALBUM_LIMITS.title, "Titre");
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (description.length > ALBUM_LIMITS.description) throw new H.HubError("invalid", `Description invalide (${ALBUM_LIMITS.description} caractères max)`);
  const n = await d.prepare("SELECT COUNT(*) AS n FROM hub_albums WHERE member_id = ? AND created_at > ?").bind(me.id, H.iso(nowMs - H.HOUR_MS)).first<{ n: number }>();
  if ((n?.n ?? 0) >= ALBUM_LIMITS.albumsPerHour) throw new H.HubError("rate_limited", "Trop d'albums créés, réessayez plus tard");
  const row = await d.prepare("INSERT INTO hub_albums (member_id, title, description, created_at) VALUES (?,?,?,?) RETURNING id").bind(me.id, title, description, H.iso(nowMs)).first<{ id: number }>();
  return { id: row!.id };
}

const visibility = (v: unknown): Visibility => {
  if (!VISIBILITIES.includes(v as Visibility)) throw new H.HubError("invalid", "Visibilité invalide");
  return v as Visibility;
};

export async function addPhoto(d: D1Like, me: H.MemberRow, albumId: number, input: Record<string, unknown>, nowMs: number): Promise<{ id: number }> {
  const album = await d.prepare("SELECT member_id FROM hub_albums WHERE id = ? AND status = 'visible'").bind(albumId).first<{ member_id: number }>();
  if (!album) throw new H.HubError("not_found", "Album introuvable");
  if (album.member_id !== me.id) throw new H.HubError("forbidden", "Action non autorisée");
  const path = input.path;
  if (typeof path !== "string" || !ALBUM_FILE.test(path) || !H.isOwnImage(me.id, path)) throw new H.HubError("invalid", "Photo invalide");
  const vis = visibility(input.visibility ?? "public");
  const n = await d.prepare("SELECT COUNT(*) AS n FROM hub_album_photos WHERE album_id = ?").bind(albumId).first<{ n: number }>();
  if ((n?.n ?? 0) >= ALBUM_LIMITS.photosPerAlbum) throw new H.HubError("invalid", `Album plein (${ALBUM_LIMITS.photosPerAlbum} photos max)`);
  const row = await d.prepare("INSERT OR IGNORE INTO hub_album_photos (album_id, r2_key, visibility, created_at) VALUES (?,?,?,?) RETURNING id").bind(albumId, path, vis, H.iso(nowMs)).first<{ id: number }>();
  if (!row) throw new H.HubError("conflict", "Photo déjà ajoutée");
  return { id: row.id };
}

const photoOwner = (d: D1Like, photoId: number) =>
  d.prepare("SELECT a.member_id, p.r2_key FROM hub_album_photos p JOIN hub_albums a ON a.id = p.album_id WHERE p.id = ? AND p.status = 'visible' AND a.status = 'visible'")
    .bind(photoId).first<{ member_id: number; r2_key: string }>();

const canSeePhoto = async (d: D1Like, viewer: number, photoId: number) =>
  !!(await d.prepare(`SELECT 1 AS ok FROM hub_album_photos p JOIN hub_albums a ON a.id = p.album_id JOIN hub_members m ON m.id = a.member_id WHERE p.id = ? AND a.status = 'visible' AND ${CAN_SEE}`)
    .bind(photoId, ...see(viewer)).first());

export async function setVisibility(d: D1Like, me: H.MemberRow, photoId: number, value: unknown): Promise<void> {
  const vis = visibility(value);
  const row = await photoOwner(d, photoId);
  if (!row || row.member_id !== me.id) throw new H.HubError("not_found", "Photo introuvable");
  await d.prepare("UPDATE hub_album_photos SET visibility = ? WHERE id = ?").bind(vis, photoId).run();
}

/** Author: real delete, returns the files to erase. Moderator: hides (kept as evidence). */
export async function removePhoto(d: D1Like, me: H.MemberRow, photoId: number): Promise<string[]> {
  const row = await photoOwner(d, photoId);
  if (row && row.member_id === me.id) {
    await d.batch([
      d.prepare("DELETE FROM hub_photo_reports WHERE photo_id = ?").bind(photoId),
      d.prepare("DELETE FROM hub_album_photos WHERE id = ?").bind(photoId),
    ]);
    return [row.r2_key];
  }
  // a moderator acts on what they can see, or on what was reported to them: never on an unreported private photo
  const reachable = !!row && ((await canSeePhoto(d, me.id, photoId)) || !!(await d.prepare("SELECT 1 AS ok FROM hub_photo_reports WHERE photo_id = ?").bind(photoId).first()));
  if (!reachable) throw new H.HubError("not_found", "Photo introuvable");
  if (me.role !== "moderator") throw new H.HubError("forbidden", "Action non autorisée");
  await hidePhoto(d, photoId);
  return [];
}

export async function removeAlbum(d: D1Like, me: H.MemberRow, albumId: number): Promise<string[]> {
  const { album } = await getAlbum(d, me.id, albumId);
  if (album.member_id !== me.id) {
    if (me.role !== "moderator") throw new H.HubError("forbidden", "Action non autorisée");
    await d.prepare("UPDATE hub_albums SET status = 'hidden' WHERE id = ?").bind(albumId).run();
    return [];
  }
  const { results } = await d.prepare("SELECT r2_key FROM hub_album_photos WHERE album_id = ?").bind(albumId).all<{ r2_key: string }>();
  await d.batch([
    d.prepare("DELETE FROM hub_photo_reports WHERE photo_id IN (SELECT id FROM hub_album_photos WHERE album_id = ?)").bind(albumId),
    d.prepare("DELETE FROM hub_album_photos WHERE album_id = ?").bind(albumId),
    d.prepare("DELETE FROM hub_albums WHERE id = ?").bind(albumId),
  ]);
  return results.map(r => r.r2_key);
}

export async function reportPhoto(d: D1Like, me: H.MemberRow, photoId: number, rawReason: unknown, nowMs: number): Promise<void> {
  const reason = H.cleanBody(rawReason, H.LIMITS.reason, "Motif");
  if (!(await canSeePhoto(d, me.id, photoId))) throw new H.HubError("not_found", "Photo introuvable");
  await d.prepare("INSERT OR IGNORE INTO hub_photo_reports (photo_id, member_id, reason, created_at) VALUES (?,?,?,?)").bind(photoId, me.id, reason, H.iso(nowMs)).run();
}

export interface PhotoReport { id: number; photo_id: number; reason: string; created_at: string; reporter: string; r2_key: string; status: string; album_title: string }
export async function listPhotoReports(d: D1Like): Promise<PhotoReport[]> {
  const { results } = await d.prepare(
    `SELECT r.id, r.photo_id, r.reason, r.created_at, m.display_name AS reporter, p.r2_key, p.status, a.title AS album_title
     FROM hub_photo_reports r JOIN hub_members m ON m.id = r.member_id JOIN hub_album_photos p ON p.id = r.photo_id JOIN hub_albums a ON a.id = p.album_id
     ORDER BY r.id DESC LIMIT 100`,
  ).all<PhotoReport>();
  return results;
}
export async function hidePhoto(d: D1Like, photoId: number): Promise<void> {
  await d.prepare("UPDATE hub_album_photos SET status = 'hidden' WHERE id = ?").bind(photoId).run();
}
export async function dismissPhotoReport(d: D1Like, reportId: number): Promise<void> {
  await d.prepare("DELETE FROM hub_photo_reports WHERE id = ?").bind(reportId).run();
}
