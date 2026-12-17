import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import * as z from "zod/v4";
import {
  ingest,
  challengeURL,
  IngestionError,
  type IngestDependencies,
} from "./ingest";
import {
  category,
  openRegistry,
  RegistryError,
  type Projection,
} from "./store";

const submit = z.strictObject({
  source: z.string().min(1).max(2048),
  id: z.string().min(1).max(256),
  category: category.default("other"),
});
const directory = new Map([
  ["/admin", ["admin.html", "text/html"]],
  ["/admin.css", ["admin.css", "text/css"]],
  ["/admin.js", ["admin.js", "text/javascript"]],
] as const);
async function body(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new RegistryError(415, "Send JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32768) throw new RegistryError(413, "Request too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
  } catch {
    throw new RegistryError(400, "Malformed JSON.");
  }
}

interface Config extends Omit<IngestDependencies, "challenge"> {
  origin: string;
  secret: string;
  path: string;
  recordLimit?: number;
  reconcileIntervalMs?: number;
  builtins: string[];
  projection: Projection;
  identify: (
    token: string
  ) => Promise<{ user: string; admin: () => Promise<boolean> } | null>;
}
export function registryServer(config: Config) {
  const store = openRegistry(
    config.path,
    config.origin,
    config.builtins,
    config.projection,
    config.recordLimit
  );
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader(
      "content-security-policy",
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    function json(data: unknown, status = 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    }
    function asset(row: ReturnType<typeof store.asset>, published = false) {
      if (!row || !(row.bytes instanceof Uint8Array))
        throw new RegistryError(404, "Unknown asset.");
      if (published) {
        res.setHeader("access-control-allow-origin", "*");
        res.setHeader("cache-control", "public, max-age=31536000, immutable");
      }
      res.setHeader(
        "content-type",
        String(row.type).startsWith("image/")
          ? String(row.type)
          : "text/plain; charset=utf-8"
      );
      res.end(row.bytes);
    }
    try {
      const url = new URL(req.url ?? "/", config.origin);
      const route = req.method + " " + url.pathname;
      const archive = /^GET \/(assets|bundles)\/([a-f0-9]{64})$/.exec(route);
      if (archive)
        return asset(
          archive[1] === "assets"
            ? store.publicAsset(archive[2]!)
            : store.bundle(archive[2]!),
          true
        );
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      const identity = token ? await config.identify(token) : null;
      if (!identity) throw new RegistryError(401, "Sign in to CasualOS.");
      const { user } = identity;
      const challenge = (source: string) =>
        createHmac("sha256", config.secret)
          .update(JSON.stringify([user, challengeURL(source)]))
          .digest("hex");
      const param = (name: string) => url.searchParams.get(name) ?? "";
      if (route === "GET /api/registry/challenge") {
        const source = param("source");
        return json({
          url: challengeURL(source),
          challenge: challenge(source),
        });
      }
      if (route === "GET /api/registry/status")
        return json(store.status(user, url.searchParams.get("id")));
      if (route === "POST /api/registry/submit") {
        const input = submit.safeParse(await body(req)).data;
        if (!input)
          throw new RegistryError(
            400,
            "Supply a source, declared ID and valid category."
          );
        store.reserve(user);
        const { release, assets } = await ingest(
          { ...input, publisherId: user },
          { ...config, challenge: challenge(input.source) }
        );
        return json(
          store.add(input.source, input.category, release, assets),
          201
        );
      }
      const decision = route === "POST /api/registry/decision";
      const input = decision ? await body(req) : undefined;
      if (!(await identity.admin()))
        throw new RegistryError(403, "Reviewer access required.");
      if (route === "GET /api/registry/queue") return json(store.queue());
      if (route === "GET /api/registry/asset")
        return asset(store.asset(param("submissionId"), param("url")));
      if (decision) {
        await store.decide(user, input);
        return json({ ok: true });
      }
      const file = directory.get(
        url.pathname as "/admin" | "/admin.css" | "/admin.js"
      );
      if (req.method === "GET" && file) {
        res.setHeader("content-type", file[1] + "; charset=utf-8");
        return res.end(readFileSync(new URL(file[0], import.meta.url)));
      }
      throw new RegistryError(404, "Unknown operation.");
    } catch (error) {
      if (error instanceof RegistryError)
        return json({ error: error.message }, error.status);
      if (error instanceof IngestionError)
        return json({ error: error.message }, 400);
      json({ error: "Registry unavailable. Refresh the queue or retry." }, 503);
    }
  });
  const repair = () => {
    void store
      .reconcile()
      .catch(() => console.warn("Unable to check registry projections."));
  };
  const timer = setInterval(repair, config.reconcileIntervalMs ?? 60_000);
  timer.unref();
  server.once("listening", repair);
  server.on("close", () => {
    clearInterval(timer);
    store.close();
  });
  return server;
}
