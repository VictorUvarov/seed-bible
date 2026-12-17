import { startAdminProxy } from "../lib/adminProxy.js";
import { loadExtensionProjectInfo } from "../lib/project.js";
import { createClient, signIn } from "../lib/recordsClient.js";

// Only an explicitly configured registry may receive the user's session.
// Never infer a registry from the public extension set or its publisher.
export async function connectRegistry() {
  const value = process.env.SEED_BIBLE_REGISTRY_URL;
  const url = value && URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.username ||
    url.password ||
    url.href !== url.origin + "/" ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "[::1]"].includes(url.hostname))
    )
  ) {
    throw new Error(
      "Set SEED_BIBLE_REGISTRY_URL to a trusted HTTPS origin or a local test server on 127.0.0.1."
    );
  }
  if (!process.env.SEED_BIBLE_SESSION_KEY && !process.stdin.isTTY) {
    throw new Error(
      "Set SEED_BIBLE_SESSION_KEY or sign in from an interactive terminal."
    );
  }
  const session =
    process.env.SEED_BIBLE_SESSION_KEY ||
    (await signIn(createClient())).sessionKey;
  return async (path: string, body?: string) => {
    try {
      const target = new URL(path, url);
      if (target.origin !== url.origin) throw new Error();
      return await fetch(target, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${session}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(
          path === "/api/registry/submit" ? 180_000 : 60_000
        ),
      });
    } catch {
      throw new Error(
        "Could not reach the configured registry. Check SEED_BIBLE_REGISTRY_URL and retry."
      );
    }
  };
}

async function request(path: string, input?: unknown) {
  const send = await connectRegistry();
  const response = await send("/api/registry/" + path, JSON.stringify(input));
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const message =
      typeof data?.error === "string"
        ? JSON.stringify(data.error)
        : "Unexpected response";
    throw new Error(`Registry request failed (${response.status}) ${message}`);
  }
  console.log(JSON.stringify(data, null, 2));
}

export async function runSubmit(
  source: string,
  options: { id?: string; category: string }
) {
  const id = options.id ?? (await loadExtensionProjectInfo()).extensionId;
  await request("submit", { source, id, category: options.category });
}

export async function runStatus(id?: string) {
  await request(id ? "status?" + new URLSearchParams({ id }) : "status");
}

export async function runChallenge(source: string) {
  await request("challenge?" + new URLSearchParams({ source }));
}

export async function runAdmin() {
  const { url } = await startAdminProxy(await connectRegistry());
  console.log(
    `Open this private, single-use link on this computer. Press Ctrl+C to close the review server.\n${url}`
  );
}
