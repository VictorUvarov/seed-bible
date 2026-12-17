import {
  connectRegistry,
  runChallenge,
  runStatus,
  runSubmit,
} from "@packages/seed-bible-extension-scripts/src/commands/registry";
import { startAdminProxy } from "@packages/seed-bible-extension-scripts/src/lib/adminProxy";
import { recordDataUrl } from "@packages/seed-bible-extension-scripts/src/lib/recordsClient";

const endpoint = "https://registry.example.org";
const session = "private-session";
const source = recordDataUrl(
  "https://auth.seedbible.org",
  "publisher",
  "extension-sets/verse-art"
);
beforeEach(() => {
  vi.stubEnv("SEED_BIBLE_REGISTRY_URL", endpoint);
  vi.stubEnv("SEED_BIBLE_SESSION_KEY", session);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("store publisher commands", () => {
  it("asks only the registry for the independent-host proof and preserves source queries", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const value = "https://host.example.org/site/extension-set.json?x=1&y=2";
    const proof = {
      url: "https://host.example.org/site/seed-bible-verification.txt",
      challenge: "verify-this",
    };
    const send = vi.fn(async (_url: URL) => Response.json(proof));
    vi.stubGlobal("fetch", send);
    await runChallenge(value);
    const [url] = send.mock.calls[0]!;
    expect(url.origin + url.pathname).toBe(
      endpoint + "/api/registry/challenge"
    );
    expect(url.searchParams.get("source")).toBe(value);
    expect(JSON.parse(log.mock.calls[0]![0])).toEqual(proof);
  });

  it.each([
    "",
    "http://registry.example.org",
    "https://user:pw@registry.example.org",
    "https://registry.example.org/path",
    "file:///tmp/registry",
  ])(
    "refuses an unsafe registry origin %s before sending credentials",
    async (value) => {
      vi.stubEnv("SEED_BIBLE_REGISTRY_URL", value);
      const send = vi.fn();
      vi.stubGlobal("fetch", send);
      await expect(runStatus()).rejects.toThrow("SEED_BIBLE_REGISTRY_URL");
      expect(send).not.toHaveBeenCalled();
    }
  );

  it("reports submission errors and refuses cross-origin destinations", async () => {
    const send = vi.fn(async () =>
      Response.json({ error: "Invalid media." }, { status: 400 })
    );
    vi.stubGlobal("fetch", send);
    await expect(
      runSubmit(source, { id: "verse-art", category: "visual" })
    ).rejects.toThrow("Invalid media.");
    const request = await connectRegistry();
    await expect(request("//other.example.org/path")).rejects.toThrow(
      "configured registry"
    );
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("review server", () => {
  it("keeps the session on the CLI and restricts access to the local review pages and API", async () => {
    const send = vi.fn(async (path: string, _body?: string) => {
      if (path.startsWith("/api/registry/asset"))
        return new Response("submitted code", {
          headers: { "content-type": "text/javascript" },
        });
      if (path === "/admin")
        return new Response("<main>Review</main>", {
          headers: { "content-type": "text/html" },
        });
      return Response.json({ ok: true });
    });
    const { server, url } = await startAdminProxy(send);
    try {
      const { origin } = new URL(url);
      const first = await fetch(url, { redirect: "manual" });
      expect(first.status).toBe(303);
      expect(first.headers.get("location")).toBe("/admin");
      expect(first.headers.get("set-cookie")).toContain("HttpOnly");
      const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
      expect(cookie).not.toContain(session);
      expect((await fetch(url)).status).toBe(403);
      expect((await fetch(origin + "/api/registry/queue")).status).toBe(403);
      expect(
        (await fetch(origin + "/api/registry/status", { headers: { cookie } }))
          .status
      ).toBe(404);
      const decision = origin + "/api/registry/decision";
      const post = {
        method: "POST",
        body: '{"action":"approve"}',
        headers: { cookie, origin, "content-type": "application/json" },
      };
      expect(
        (
          await fetch(decision, {
            ...post,
            headers: { ...post.headers, origin: "https://other.example.org" },
          })
        ).status
      ).toBe(403);
      expect(send).not.toHaveBeenCalled();

      const html = await fetch(origin + "/admin", { headers: { cookie } });
      expect(html.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'"
      );
      expect(await html.text()).toContain("Review");
      const asset = await fetch(origin + "/api/registry/asset?url=code", {
        headers: { cookie },
      });
      expect(asset.headers.get("content-type")).toContain("text/plain");
      expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await (await fetch(decision, post)).json()).toEqual({ ok: true });
      expect(send.mock.calls).toEqual([
        ["/admin", undefined],
        ["/api/registry/asset?url=code", undefined],
        ["/api/registry/decision", post.body],
      ]);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
