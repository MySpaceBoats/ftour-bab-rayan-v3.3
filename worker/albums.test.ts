import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHubHarness, type HubHarness } from "./test-hub";

let h: HubHarness;
let erased: string[];
beforeEach(() => {
  h = createHubHarness();
  for (const f of ["social", "albums"]) h.sqlite.exec(readFileSync(new URL(`./d1/${f}.sql`, import.meta.url).pathname, "utf8"));
  erased = [];
  h.env.GALLERY_MEDIA = { delete: async (k: string | string[]) => { erased.push(...[k].flat()); } } as never;
});

type Who = { session: string; member: { id: number } };
const post = async (path: string, who: Who, body?: unknown) => (await h.call("POST", `/hub/albums/${path}`, { token: who.session, body })).json() as Promise<any>;
const status = async (method: string, path: string, who: Who, body?: unknown) => (await h.call(method, `/hub/albums/${path}`, { token: who.session, body })).status;
const view = async (albumId: number, who: Who) => (await h.call("GET", `/hub/albums/albums/${albumId}`, { token: who.session })).json() as Promise<any>;
const list = async (who: Who, q = "") => ((await (await h.call("GET", `/hub/albums/albums${q}`, { token: who.session })).json()) as any).albums as any[];

async function setup() {
  const owner = await h.signIn("o@x.ma");
  const friend = await h.signIn("f@x.ma");
  const other = await h.signIn("z@x.ma");
  const mod = await h.signIn("m@x.ma");
  h.sqlite.prepare("UPDATE hub_members SET role = 'moderator' WHERE id = ?").run(mod.member.id);
  h.sqlite.prepare("INSERT INTO hub_friendships (requester_id, addressee_id, status, created_at) VALUES (?,?,'accepted','2026-01-01')").run(friend.member.id, owner.member.id);
  const { id: album } = await post("albums", owner, { title: "Iftar", description: "Soir 1" });
  const add = async (visibility: string) => (await post(`albums/${album}/photos`, owner, { path: `${owner.member.id}/album-${visibility}.jpg`, visibility })).id as number;
  return { owner, friend, other, mod, album: album as number, add };
}

describe("albums photo", () => {
  it("requires a session", async () => {
    expect((await h.call("GET", "/hub/albums/albums")).status).toBe(401);
  });

  it("filters photos by visibility for each viewer and never leaks keys or emails", async () => {
    const s = await setup();
    await s.add("public"); await s.add("friends"); await s.add("private");
    expect((await view(s.album, s.owner)).photos).toHaveLength(3);
    expect((await view(s.album, s.friend)).photos).toHaveLength(2);
    expect((await view(s.album, s.other)).photos).toHaveLength(1);
    expect((await view(s.album, s.mod)).photos).toHaveLength(1);
    const seen = await view(s.album, s.other);
    expect(seen.album).toMatchObject({ title: "Iftar", mine: false, photo_count: 1 });
    expect(seen.photos[0].visibility).toBeUndefined();
    expect(JSON.stringify(seen)).not.toMatch(/r2_key|avatar_key|@x\.ma|album-private/);
  });

  it("hides empty and private-only albums from others", async () => {
    const s = await setup();
    expect(await list(s.other)).toEqual([]);
    expect(await list(s.owner)).toHaveLength(1);
    const p = await s.add("private");
    expect(await list(s.friend)).toEqual([]);
    expect(await status("GET", `albums/${s.album}`, s.friend)).toBe(404);
    expect(await status("PUT", `photos/${p}`, s.friend, { visibility: "public" })).toBe(404);
    expect(await status("PUT", `photos/${p}`, s.owner, { visibility: "public" })).toBe(200);
    expect(await list(s.other)).toHaveLength(1);
    expect(await list(s.other, "?mine=1")).toEqual([]);
  });

  it("accepts only the author's own album uploads", async () => {
    const s = await setup();
    const url = `albums/${s.album}/photos`;
    for (const path of [`${s.other.member.id}/album-a.jpg`, `${s.owner.member.id}/post.jpg`, `${s.owner.member.id}/album-v.mp4`]) {
      expect(await status("POST", url, s.owner, { path })).toBe(400);
    }
    expect(await status("POST", url, s.other, { path: `${s.other.member.id}/album-a.jpg` })).toBe(403);
    expect(await status("POST", url, s.owner, { path: `${s.owner.member.id}/album-a.jpg`, visibility: "world" })).toBe(400);
    const up = await (await h.call("POST", "/hub/media", { token: s.owner.session, body: { contentType: "image/jpeg", purpose: "album" } })).json() as any;
    expect(up.path).toMatch(new RegExp(`^${s.owner.member.id}/album-`));
    expect(await status("POST", url, s.owner, { path: up.path })).toBe(200);
    expect(await status("POST", url, s.owner, { path: up.path })).toBe(409);
  });

  it("lets the author delete for good and erases the files", async () => {
    const s = await setup();
    const p = await s.add("public"); await s.add("friends");
    expect(await status("DELETE", `photos/${p}`, s.other)).toBe(403);
    expect(await status("DELETE", `albums/${s.album}`, s.other)).toBe(403);
    expect(await status("DELETE", `photos/${p}`, s.owner)).toBe(200);
    expect(erased).toEqual([`private/hub/${s.owner.member.id}/album-public.jpg`]);
    expect(await status("DELETE", `albums/${s.album}`, s.owner)).toBe(200);
    expect(erased).toHaveLength(2);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM hub_album_photos").get()).toMatchObject({ n: 0 });
  });

  it("moderator removes what they can see, not an unreported private photo", async () => {
    const s = await setup();
    const pub = await s.add("public"), priv = await s.add("private");
    expect(await status("DELETE", `photos/${priv}`, s.mod)).toBe(404);
    expect(await status("DELETE", `photos/${pub}`, s.mod)).toBe(200);
    expect(erased).toEqual([]);
    expect((await view(s.album, s.owner)).photos.map((p: any) => p.id)).toEqual([priv]);
    await s.add("friends");
    const p2 = (await post(`albums/${s.album}/photos`, s.owner, { path: `${s.owner.member.id}/album-b.jpg` })).id;
    expect(await status("DELETE", `albums/${s.album}`, s.mod)).toBe(200);
    expect(await list(s.owner)).toEqual([]);
    expect(await status("PUT", `photos/${p2}`, s.owner, { visibility: "private" })).toBe(404);
  });

  it("reports a visible photo; admin hides or dismisses", async () => {
    const s = await setup();
    const pub = await s.add("public"), priv = await s.add("private");
    expect(await status("POST", `photos/${priv}/report`, s.other, { reason: "x" })).toBe(404);
    expect(await status("POST", `photos/${pub}/report`, s.other, { reason: "" })).toBe(400);
    expect(await status("POST", `photos/${pub}/report`, s.other, { reason: "gênant" })).toBe(200);
    expect((await h.call("GET", "/hub/albums/admin/reports", { token: s.other.session })).status).toBe(403);
    const { reports } = await (await h.call("GET", "/hub/albums/admin/reports", { admin: "admin" })).json() as any;
    expect(reports[0]).toMatchObject({ photo_id: pub, reason: "gênant", status: "visible", album_title: "Iftar" });
    expect((await h.call("POST", `/hub/albums/admin/photos/${pub}/hide`, { admin: "admin" })).status).toBe(200);
    expect(await status("GET", `albums/${s.album}`, s.other)).toBe(404);
    expect((await h.call("POST", `/hub/albums/admin/reports/${reports[0].id}/dismiss`, { admin: "admin" })).status).toBe(200);
  });
});
