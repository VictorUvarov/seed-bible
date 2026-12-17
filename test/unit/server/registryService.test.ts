// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { registryServer } from "../../../server/registry/service";
import { recordsAdapter } from "../../../server/registry/records";
import {
  verifyRegistryRelease,
  type RegistryListing,
  type RegistryRelease,
} from "../../../packages/seed-bible/seed-bible/managers/extensionRegistrySchema";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  while (cleanup.length) await cleanup.pop()!();
});

async function setup(recordLimit?: number, reconcileIntervalMs?: number) {
  const path = mkdtempSync(join(tmpdir(), "registry-"));
  const files = new Map<string, Buffer>();
  const source = "https://example.org/guide/set.json";
  const url = new URL("bundle.js", source).href;
  const id = "guide";
  const identity = "https://example.org/guide/#guide";
  const catalog = new Map<string, RegistryListing>();
  const releases = new Map<string, RegistryRelease>();
  const admins = new Set(["admin", "reviewer"]);
  const listing = vi.fn(async (key: string, value?: RegistryListing) => {
    if (value) catalog.set(key, value);
    else catalog.delete(key);
  });
  const download = vi.fn(async (key: string) => files.get(key)!);
  const config = {
    recordLimit,
    reconcileIntervalMs,
    origin: "https://archive.example.org",
    secret: "test",
    path: join(path, "store.sqlite"),
    recordsOrigin: "https://auth.example.org",
    builtins: ["notes"],
    identify: async (user: string) => ({
      user,
      admin: async () => admins.has(user),
    }),
    projection: {
      readListing: async (key: string) => catalog.get(key),
      listing,
      snapshot: async (release: RegistryRelease) => {
        releases.set(release.releaseId, release);
      },
    },
    readData: vi.fn(),
    download,
  };
  let server = registryServer(config);
  let address = "";
  async function start() {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const info = server.address();
    if (!info || typeof info === "string") throw new Error();
    address = "http://127.0.0.1:" + info.port;
  }
  async function close() {
    server.close();
    await once(server, "close");
  }
  await start();
  cleanup.push(async () => {
    await close();
    rmSync(path, { recursive: true });
  });
  async function restart() {
    await close();
    server = registryServer(config);
    await start();
  }
  const request = (path: string, user = "", body?: unknown) =>
    fetch(address + path, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        ...(user ? { authorization: "Bearer " + user } : {}),
      },
      body: JSON.stringify(body),
    });
  const api = async (
    path: string,
    user: string,
    body?: unknown,
    status = 200
  ) => {
    const r = await request("/api/registry/" + path, user, body);
    const data = await r.json();
    expect(r.status, JSON.stringify(data)).toBe(status);
    return data;
  };
  function publish(version: string, code = "version " + version) {
    files.set(url, Buffer.from(code));
    const integrity =
      "sha384-" + createHash("sha384").update(code).digest("base64");
    const meta = {
      id,
      version,
      integrity,
      translations: { en: { title: "Guide", description: "Study" } },
      permissions: version === "1" ? [] : ["reading:position"],
    };
    files.set(
      source,
      Buffer.from(JSON.stringify({ id, extensions: [{ url, meta }] }))
    );
  }
  async function prove(user: string) {
    const proof = await api(
      "challenge?source=" + encodeURIComponent(source),
      user
    );
    files.set(proof.url, Buffer.from(proof.challenge));
  }
  await prove("author");
  publish("1");
  const submit = (user = "author", status = 201) =>
    api("submit", user, { id, source, category: "visual" }, status);
  const decide = (
    submissionId: string,
    revision: number,
    action = "approve"
  ) => ({ decisionId: randomUUID(), submissionId, revision, action });
  return {
    api,
    admins,
    catalog,
    listing,
    releases,
    identity,
    publish,
    submit,
    request,
    restart,
    decide,
    prove,
    download,
    url,
  };
}

it("keeps reviews private through approval, rejection, correction, promotion and unlisting", async () => {
  const h = await setup();
  const first = await h.submit();
  expect(await h.submit()).toEqual(first);
  expect(h.catalog.size).toBe(0);
  const review = (await h.api("queue", "admin")).items[0];
  const bundle = "/bundles/" + review.release.releaseId;
  expect((await h.request(bundle)).status).toBe(404);
  const inspect =
    "/api/registry/asset?" +
    new URLSearchParams({ submissionId: first.id, url: h.url });
  expect((await h.request(inspect, "author")).status).toBe(403);
  expect(await (await h.request(inspect, "admin")).text()).toBe("version 1");
  await h.api("decision", "admin", h.decide(first.id, 0));
  expect(
    await verifyRegistryRelease(h.releases.get(review.release.releaseId)!)
  ).toBe(true);
  const live = () => h.catalog.get(h.identity);
  expect(live()).toMatchObject({ version: "1" });
  h.publish("2");
  const update = await h.submit();
  const queue = (await h.api("queue", "admin")).items;
  expect(queue[1].live.extension.meta.permissions).toEqual([]);
  expect(queue[1].release.extension.meta.permissions).toEqual([
    "reading:position",
  ]);
  expect(live()).toMatchObject({ version: "1" });
  await h.api("decision", "admin", {
    ...h.decide(update.id, 1, "reject"),
    feedback: "Describe access",
    notes: "private reason",
  });
  const result = await h.api("status?id=" + update.id, "author");
  expect(result.items[0]).toMatchObject({
    state: "rejected",
    feedback: "Describe access",
  });
  expect(JSON.stringify(result)).not.toContain("private reason");
  expect(live()).toMatchObject({ version: "1" });
  h.publish("2", "corrected version 2");
  const correction = await h.submit();
  expect(correction.id).not.toBe(update.id);
  await h.api("decision", "reviewer", h.decide(correction.id, 2));
  expect(live()).toMatchObject({ version: "2" });
  expect(
    JSON.stringify([...h.catalog.values(), ...h.releases.values()])
  ).not.toMatch(/private reason|Describe access/);
  const latest = (await h.api("queue", "admin")).items[0];
  expect(latest.history[1].notes).toBe("private reason");
  await h.api("decision", "admin", h.decide(correction.id, 3, "unlist"));
  expect(h.catalog.size).toBe(0);
  expect(await (await h.request(bundle)).text()).toBe("version 1");
  expect(
    await (await h.request("/bundles/" + latest.release.releaseId)).text()
  ).toBe("corrected version 2");
});

it("binds publishers, rechecks admin access, and limits attempts before downloads", async () => {
  const h = await setup();
  await h.api("submit", "", {}, 401);
  const { id } = await h.submit();
  await h.api("queue", "author", undefined, 403);
  await h.api("status?id=" + id, "other", undefined, 404);
  await h.prove("other");
  await h.submit("other", 403);
  await h.api("queue", "admin");
  h.admins.delete("admin");
  await h.api("decision", "admin", h.decide(id, 0), 403);
  await h.api("decision", "author", h.decide(id, 0), 403);
  expect(h.catalog.size).toBe(0);
  await h.prove("author");
  for (let i = 0; i < 9; i++) await h.submit();
  h.download.mockClear();
  await h.submit("author", 429);
  expect(h.download).not.toHaveBeenCalled();
});

it("reserves one decision across a failed promotion and process restart", async () => {
  const h = await setup();
  const first = await h.submit();
  await h.api("decision", "admin", h.decide(first.id, 0));
  h.publish("2");
  const { id } = await h.submit();
  const d = h.decide(id, 1);
  h.listing.mockRejectedValueOnce(new Error("unavailable"));
  await h.api("decision", "admin", d, 503);
  expect(h.catalog.get(h.identity)).toMatchObject({ version: "1" });
  await h.restart();
  await h.api(
    "decision",
    "reviewer",
    { ...h.decide(id, 1, "reject"), feedback: "no" },
    409
  );
  const retry = (await h.api("queue", "admin")).items[1].retry;
  expect(retry).toEqual(d);
  await h.api("decision", "admin", retry);
  await h.api("decision", "admin", retry);
  expect(h.listing).toHaveBeenCalledTimes(3);
  expect(h.catalog.get(h.identity)).toMatchObject({ version: "2" });
  await h.api("decision", "admin", { ...retry, notes: "change" }, 409);
});

it("allows a single winner and treats editorial placement independently", async () => {
  const h = await setup();
  const { id } = await h.submit();
  const race = await Promise.all(
    ["admin", "reviewer"].map((user) =>
      h.request("/api/registry/decision", user, h.decide(id, 0))
    )
  );
  expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  const editorial = {
    category: "study",
    feature: {
      rank: 1,
      copy: { en: "Study", fr: "Étudier" },
      artwork: "https://art.example.org/image.png",
    },
  };
  await h.api("decision", "admin", { ...h.decide(id, 1, "curate"), editorial });
  expect(h.catalog.get(h.identity)).toMatchObject({ editorial });
  expect(h.catalog.get(h.identity)).not.toHaveProperty("verified");
  expect(h.catalog.get(h.identity)).not.toHaveProperty("autoinstall");
  const curated = {
    builtinId: "notes",
    decisionId: randomUUID(),
    revision: 0,
    action: "curate",
    editorial,
  };
  await h.api("decision", "admin", curated);
  expect(h.catalog.get("notes")).toEqual({
    schemaVersion: 1,
    id: "notes",
    kind: "builtin",
    editorial,
  });
  await h.api("decision", "admin", { ...curated, builtinId: "unknown" }, 404);
});

it("derives the principal and active role from CasualOS and separates the projection session", async () => {
  const calls = vi
    .fn()
    .mockResolvedValueOnce({
      sessions: [{ userId: "actual", currentSession: false }],
      success: true,
    })
    .mockResolvedValueOnce({
      roles: [{ role: "admin", expireTimeMs: 1 }],
      success: true,
    })
    .mockResolvedValueOnce({
      success: true,
      recordName: "author",
      publisherId: "author",
      data: {},
    })
    .mockResolvedValueOnce({ success: true });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    Response.json(
      await calls(
        JSON.parse(String(init.body)),
        new Headers(init.headers).get("authorization")
      )
    )
  );
  const adapter = recordsAdapter(
    "https://auth.example.org",
    "public",
    "reviewers",
    "writer"
  );
  const identity = await adapter.identify("caller");
  expect(identity?.user).toBe("actual");
  expect(await identity?.admin()).toBe(false);
  await adapter.readData("author", "manifest");
  await adapter.projection.listing("notes");
  expect(calls.mock.calls.map((c) => c[1])).toEqual([
    "Bearer caller",
    "Bearer caller",
    null,
    "Bearer writer",
  ]);
});

it("keeps rejected-only reviews visible to admins and limits pending versions", async () => {
  const h = await setup();
  const first = await h.submit();
  await h.api("decision", "admin", {
    ...h.decide(first.id, 0, "reject"),
    feedback: "Correct the title",
    notes: "internal",
  });
  const result = await h.api("queue", "reviewer");
  expect(result.items[0]).toMatchObject({
    state: "rejected",
    history: [{ notes: "internal" }],
  });
  for (let n = 2; n <= 6; n++) {
    h.publish(String(n));
    await h.submit();
  }
  h.publish("7");
  await h.submit("author", 429);
  expect(
    (await h.api("queue", "reviewer")).items.filter(
      (s: { state: string }) => s.state === "pending"
    )
  ).toHaveLength(5);
});

it("preflights Records item limits without reserving a failed decision", async () => {
  const h = await setup(1024);
  const { id } = await h.submit();
  const editorial = {
    category: "study",
    feature: {
      rank: 0,
      artwork: "https://example.org/image.png",
      copy: { en: "x".repeat(1100) },
    },
  };
  await h.api("decision", "admin", { ...h.decide(id, 0), editorial }, 413);
  await h.api("decision", "admin", h.decide(id, 0));
  expect(h.catalog.size).toBe(1);
});

it("keeps approved bytes private while the first listing is awaiting publication", async () => {
  const h = await setup();
  const submitted = await h.submit();
  expect(submitted.extensionId).toBe(h.identity);
  const approve = h.decide(submitted.id, 0);
  h.listing.mockRejectedValueOnce(new Error("offline"));
  await h.api("decision", "admin", approve, 503);
  const bundle = "/bundles/" + submitted.releaseId;
  expect((await h.request(bundle)).status).toBe(404);
  await h.restart();
  expect((await h.submit()).state).toBe("publishing");
  expect((await h.api("status", "author")).items[0]).toMatchObject({
    ...submitted,
    state: "publishing",
  });
  expect((await h.api("queue", "admin")).items[0]).toMatchObject({
    state: "publishing",
    retry: approve,
  });
  await h.api("decision", "admin", approve);
  expect((await h.request(bundle)).status).toBe(200);
  expect((await h.api("status", "author")).items[0].state).toBe("approved");
});

it("repairs a late listing write after a retry, unlisting and restart", async () => {
  const h = await setup(undefined, 15);
  const { id } = await h.submit();
  const d = h.decide(id, 0);
  let late!: () => void;
  h.listing.mockImplementationOnce(async (key, listing) => {
    late = () => h.catalog.set(key, listing!);
    throw new Error("timeout");
  });
  await h.api("decision", "admin", d, 503);
  await h.api("decision", "admin", d);
  await h.api("decision", "admin", h.decide(id, 1, "unlist"));
  await h.restart();
  late();
  expect(h.catalog.size).toBe(1);
  await vi.waitFor(() => expect(h.catalog.size).toBe(0));
  expect((await h.api("queue", "admin")).items[0].history).toHaveLength(2);
});

it("repairs a late erase after a newer approval", async () => {
  const h = await setup(undefined, 15);
  const { id } = await h.submit();
  await h.api("decision", "admin", h.decide(id, 0));
  const erase = h.decide(id, 1, "unlist");
  h.listing.mockRejectedValueOnce(new Error("timeout"));
  await h.api("decision", "admin", erase, 503);
  await h.api("decision", "admin", erase);
  h.publish("2");
  const next = await h.submit();
  await h.api("decision", "admin", h.decide(next.id, 2));
  h.catalog.delete(h.identity);
  await vi.waitFor(() =>
    expect(h.catalog.get(h.identity)).toMatchObject({ version: "2" })
  );
});

it("finishes a confirmed remote write after its acknowledgement is lost", async () => {
  const h = await setup(undefined, 15);
  const { id, releaseId } = await h.submit();
  const approve = h.decide(id, 0);
  h.listing.mockImplementationOnce(async (key, listing) => {
    h.catalog.set(key, listing!);
    throw new Error("timeout");
  });
  await h.api("decision", "admin", approve, 503);
  await vi.waitFor(async () =>
    expect((await h.api("status", "author")).items[0].state).toBe("approved")
  );
  expect((await h.request("/bundles/" + releaseId)).status).toBe(200);
  await h.api("decision", "admin", approve);
  expect(h.listing).toHaveBeenCalledOnce();
});
