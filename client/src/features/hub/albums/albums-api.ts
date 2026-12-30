import { call, type Author } from "../api";

export type Visibility = "public" | "friends" | "private";
export const VISIBILITY_LABELS: Record<Visibility, string> = { public: "Tout le monde", friends: "Mes amis", private: "Moi seul" };
export interface AlbumCard { id: number; title: string; description: string; created_at: string; mine: boolean; photo_count: number; cover: string | null; owner: Author }
export interface Photo { id: number; url: string | null; created_at: string; visibility?: Visibility }
export interface PhotoReport { id: number; photo_id: number; reason: string; created_at: string; reporter: string; status: string; album_title: string; url: string | null }

export const listAlbums = (o: { mine: boolean; cursor?: number | null }) => {
  const qs = new URLSearchParams();
  if (o.mine) qs.set("mine", "1");
  if (o.cursor) qs.set("cursor", String(o.cursor));
  return call<{ albums: AlbumCard[]; nextCursor: number | null }>("GET", `albums/albums?${qs}`);
};
export const getAlbum = (id: number) => call<{ album: AlbumCard; photos: Photo[] }>("GET", `albums/albums/${id}`);
export const createAlbum = (form: { title: string; description: string }) => call<{ id: number }>("POST", "albums/albums", { body: form });
export const removeAlbum = (id: number) => call<{ ok: true }>("DELETE", `albums/albums/${id}`);
export const addPhoto = (albumId: number, path: string, visibility: Visibility) => call<{ id: number }>("POST", `albums/albums/${albumId}/photos`, { body: { path, visibility } });
export const setVisibility = (photoId: number, visibility: Visibility) => call<{ ok: true }>("PUT", `albums/photos/${photoId}`, { body: { visibility } });
export const removePhoto = (photoId: number) => call<{ ok: true }>("DELETE", `albums/photos/${photoId}`);
export const reportPhoto = (photoId: number, reason: string) => call<{ ok: true }>("POST", `albums/photos/${photoId}/report`, { body: { reason } });

export const adminReports = () => call<{ reports: PhotoReport[] }>("GET", "albums/admin/reports", { admin: true }).then(r => r.reports);
export const adminHide = (photoId: number) => call<{ ok: true }>("POST", `albums/admin/photos/${photoId}/hide`, { admin: true });
export const adminDismiss = (reportId: number) => call<{ ok: true }>("POST", `albums/admin/reports/${reportId}/dismiss`, { admin: true });

/** Signed media URLs are cross-origin, where <a download> is ignored: fetch the bytes, then save them. */
export async function downloadPhoto(url: string, name: string): Promise<void> {
  const res = await fetch(url, { cache: "reload" });
  if (!res.ok) throw new Error("Téléchargement impossible, rechargez la page.");
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = href;
  a.download = `${name}.${/\.(jpg|png|webp|gif)(\?|$)/.exec(url)?.[1] ?? "jpg"}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
