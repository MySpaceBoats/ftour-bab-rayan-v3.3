/** REST routes of the photo albums, called from handleHubRequest for any /hub/albums/* path. */
import type { D1Like } from "./gallery-d1";
import type * as H from "./hub-d1";
import * as A from "./albums-d1";
import { id, readJson } from "./hub-http";

export interface AlbumsCtx {
  d: D1Like;
  request: Request;
  url: URL;
  path: string; // after "albums/"
  now: () => number;
  json: (data: unknown, status?: number) => Response;
  member: () => Promise<H.MemberRow>;
  admin: () => Promise<unknown>;
  sign: (p: string | null) => Promise<string | null>;
  erase: (paths: string[]) => Promise<void>;
}

export async function handleAlbumsRoute(c: AlbumsCtx): Promise<Response | null> {
  const { d, request, url, path, now, json, member, admin, sign, erase } = c;
  const match = (method: string, re: RegExp) => (request.method === method ? re.exec(path) : null);
  let m: RegExpExecArray | null;

  // member_id, avatar and file keys never leave: only signed URLs do
  const card = async ({ member_id, owner_name, owner_avatar, cover, ...a }: A.AlbumRow, viewer: number) => ({
    ...a, mine: member_id === viewer, cover: await sign(cover), owner: { id: member_id, display_name: owner_name, avatar: await sign(owner_avatar) },
  });

  if (match("GET", /^albums$/)) {
    const me = await member();
    const cursor = url.searchParams.get("cursor");
    const r = await A.listAlbums(d, me.id, { mine: url.searchParams.get("mine") === "1", cursor: cursor ? id(cursor) : null });
    return json({ albums: await Promise.all(r.albums.map(a => card(a, me.id))), nextCursor: r.nextCursor });
  }
  if (match("POST", /^albums$/)) {
    const me = await member();
    return json(await A.createAlbum(d, me, await readJson(request), now()));
  }
  if ((m = match("GET", /^albums\/([^/]+)$/))) {
    const me = await member();
    const r = await A.getAlbum(d, me.id, id(m[1]));
    const mine = r.album.member_id === me.id;
    return json({
      album: await card(r.album, me.id),
      // visibility is the author's business only
      photos: await Promise.all(r.photos.map(async p => ({ id: p.id, created_at: p.created_at, url: await sign(p.r2_key), ...(mine ? { visibility: p.visibility } : {}) }))),
    });
  }
  if ((m = match("DELETE", /^albums\/([^/]+)$/))) {
    await erase(await A.removeAlbum(d, await member(), id(m[1])));
    return json({ ok: true });
  }
  if ((m = match("POST", /^albums\/([^/]+)\/photos$/))) {
    const me = await member();
    return json(await A.addPhoto(d, me, id(m[1]), await readJson(request), now()));
  }
  if ((m = match("PUT", /^photos\/([^/]+)$/))) {
    const me = await member();
    await A.setVisibility(d, me, id(m[1]), (await readJson(request)).visibility);
    return json({ ok: true });
  }
  if ((m = match("DELETE", /^photos\/([^/]+)$/))) {
    await erase(await A.removePhoto(d, await member(), id(m[1])));
    return json({ ok: true });
  }
  if ((m = match("POST", /^photos\/([^/]+)\/report$/))) {
    const me = await member();
    await A.reportPhoto(d, me, id(m[1]), (await readJson(request)).reason, now());
    return json({ ok: true });
  }

  // ---- admin (Supabase bearer + role) ------------------------------------
  if (match("GET", /^admin\/reports$/)) {
    await admin();
    const reports = await A.listPhotoReports(d);
    return json({ reports: await Promise.all(reports.map(async ({ r2_key, ...r }) => ({ ...r, url: await sign(r2_key) }))) });
  }
  if ((m = match("POST", /^admin\/photos\/([^/]+)\/hide$/))) { await admin(); await A.hidePhoto(d, id(m[1])); return json({ ok: true }); }
  if ((m = match("POST", /^admin\/reports\/([^/]+)\/dismiss$/))) { await admin(); await A.dismissPhotoReport(d, id(m[1])); return json({ ok: true }); }

  return null;
}
