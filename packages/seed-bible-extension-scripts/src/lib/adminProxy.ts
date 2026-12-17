import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

const paths = new Set([
  "GET /admin",
  "GET /admin.js",
  "GET /admin.css",
  "GET /api/registry/queue",
  "GET /api/registry/asset",
  "POST /api/registry/decision",
]);

/**
 * Only the CLI holds the CasualOS session. Exchange a single-use link for a
 * browser session on this loopback port. Never proxy browser headers, cookies,
 * arbitrary destinations or redirects.
 */
export async function startAdminProxy(
  send: (path: string, body?: string) => Promise<Response>
) {
  let link: string | undefined = "/" + randomBytes(32).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const server = createServer(async (req, res) => {
    const fail = (status: number) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: "Review request failed. Check your session and try again.",
        })
      );
    };

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"
    );
    const path = req.url ?? "";
    if (
      req.headers.host !== host ||
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      (req.method === "POST" && req.headers.origin !== origin)
    ) {
      return fail(403);
    }
    if (req.method === "GET" && path === link) {
      link = undefined;
      res.writeHead(303, {
        Location: "/admin",
        "Set-Cookie": `${cookie}; Path=/; HttpOnly; SameSite=Strict`,
      });
      return res.end();
    }
    if (!req.headers.cookie?.split(/;\s*/).includes(cookie)) return fail(403);
    const [route] = path.split("?");
    if (!paths.has(`${req.method} ${route}`)) return fail(404);

    try {
      let body: string | undefined;
      if (req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0] !== "application/json")
          return fail(415);
        req.setEncoding("utf8");
        body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 64 * 1024) return fail(413);
        }
      }
      const response = await send(path, body);
      const type =
        response.headers.get("content-type") ?? "application/octet-stream";
      if (route === "/api/registry/asset" && response.ok) {
        // Even a direct navigation to a submitted file must never run it.
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
        if (!/^image\/(png|jpeg|webp|svg\+xml)(;|$)/i.test(type)) {
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
        }
      }
      if (!res.hasHeader("Content-Type")) res.setHeader("Content-Type", type);
      const bytes = await response.arrayBuffer();
      res.writeHead(response.status);
      return res.end(Buffer.from(bytes));
    } catch {
      return fail(502);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing local review address.");
  const host = "127.0.0.1:" + address.port;
  const origin = "http://" + host;
  const cookie = `registry-${address.port}=${secret}`;
  return { server, url: origin + link };
}
