import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import sharp from "sharp";
import * as z from "zod/v4";
import {
  extensionSource,
  sourcedExtensionId,
} from "../../packages/seed-bible/seed-bible/managers/ExtensionPermissions";
import {
  parseRegistryRelease,
  registryReleaseId,
} from "../../packages/seed-bible/seed-bible/managers/extensionRegistrySchema";
import { isFetchableLogoUrl, isPublicAddress } from "../brandingIcons";

export const MANIFEST_LIMIT = 256 * 1024;
const BUNDLE_LIMIT = 5 * 1024 * 1024;

export class IngestionError extends Error {}

export interface IngestDependencies {
  challenge: string;
  recordsOrigin: string;
  fileOrigins?: string[];
  readData: (
    recordName: string,
    address: string
  ) => Promise<{ data: unknown; publisherId: string }>;
  download?: (url: string, limit: number) => Promise<Uint8Array>;
}

function checkedUrl(value: string, base?: URL): URL {
  if (!value.trim() || !URL.canParse(value, base)) {
    throw new IngestionError("Missing or invalid release URL.");
  }
  const url = new URL(value, base);
  if (!isFetchableLogoUrl(url.href) || url.hash) {
    throw new IngestionError(
      "Provide public HTTPS URLs without credentials or fragments."
    );
  }
  return url;
}

export function challengeURL(source: string) {
  return new URL("./seed-bible-verification.txt", checkedUrl(source)).href;
}

// Connect directly to the checked address. A second lookup by the HTTP
// client could return a different address. Keep the original hostname for
// TLS verification and virtual hosting, and never follow a redirect.
export async function downloadAsset(
  url: string,
  limit: number
): Promise<Uint8Array> {
  const { hostname, pathname, search } = checkedUrl(url);
  const signal = AbortSignal.timeout(10_000);
  const addresses = await lookup(hostname, { all: true });
  const first = addresses[0];
  if (
    !first ||
    addresses.some(
      ({ address, family }) =>
        !isPublicAddress(address) ||
        (family === 6 && !/^[23][0-9a-f]{3}:/i.test(address))
    )
  )
    throw new IngestionError("Release URLs must resolve to public addresses.");
  return new Promise((resolve, reject) => {
    const request = get(
      {
        hostname: first.address,
        servername: hostname,
        path: pathname + search,
        headers: { Host: hostname },
        agent: false,
        signal,
      },
      (response) => {
        if (
          response.statusCode !== 200 ||
          response.headers["content-encoding"]
        ) {
          response.destroy();
          reject(
            new IngestionError(
              "Use a direct public download without redirects or compression."
            )
          );
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("error", reject);
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            response.destroy(
              new IngestionError("Release file exceeds its size limit.")
            );
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks)));
      }
    );
    request.on("error", reject);
  });
}

const setSchema = z.object({
  id: z.string(),
  extensions: z.array(
    z.strictObject({
      url: z.string(),
      meta: z.looseObject({
        id: z.string(),
        icon: z.string().optional(),
        screenshots: z
          .array(
            z.strictObject({ src: z.string(), caption: z.string().optional() })
          )
          .optional(),
      }),
    })
  ),
});

async function validateImage(url: string, bytes: Uint8Array, icon: boolean) {
  try {
    const image = sharp(bytes, {
      limitInputPixels: 16_000_000,
      failOn: "warning",
    });
    const { format, pages } = await image.metadata();
    if (pages && pages > 1) throw new Error();
    if (icon && format === "svg") {
      // Never expose publisher-controlled markup on the registry origin.
      const png = await image
        .resize(512, 512, { fit: "inside" })
        .png()
        .toBuffer();
      return { url, bytes: png, type: "image/png" };
    }
    if (!["jpeg", "png", "webp"].includes(format)) throw new Error();
    // Metadata alone can succeed for a truncated file.
    await image.raw().toBuffer();
    return { url, bytes, type: "image/" + format };
  } catch {
    throw new IngestionError(
      icon
        ? "Invalid icon. Use PNG, JPEG, WebP or SVG."
        : "Invalid screenshot. Use PNG, JPEG or WebP."
    );
  }
}

interface SubmissionSource {
  source: string;
  id: string;
  publisherId: string;
}

function boundedReader(download = downloadAsset) {
  return async (url: string, limit: number) => {
    try {
      const bytes = await download(url, limit);
      if (!bytes.length || bytes.length > limit)
        throw new IngestionError("Empty or oversized release file.");
      return bytes;
    } catch (err) {
      if (err instanceof IngestionError) throw err;
      throw new IngestionError(
        "Could not download a release file. Check that all files are public."
      );
    }
  };
}

async function readRecordSet(
  manifestUrl: URL,
  { id, publisherId }: SubmissionSource,
  readData: IngestDependencies["readData"]
): Promise<unknown> {
  const address = "extension-sets/" + id;
  const params = manifestUrl.searchParams;
  if (
    manifestUrl.pathname !== "/api/v2/records/data" ||
    params.size !== 2 ||
    params.get("recordName") !== publisherId ||
    params.get("address") !== address
  ) {
    throw new IngestionError(
      "Submit the published data URL from your own record."
    );
  }
  const result = await readData(publisherId, address);
  if (result.publisherId !== publisherId)
    throw new IngestionError(
      "The publishing record does not identify you as publisher."
    );
  if (Buffer.byteLength(JSON.stringify(result.data) ?? "") > MANIFEST_LIMIT)
    throw new IngestionError("Manifest exceeds its size limit.");
  return result.data;
}

async function readIndependentSet(
  source: string,
  challenge: string,
  read: typeof downloadAsset
): Promise<unknown> {
  const proof = await read(challengeURL(source), 1024);
  if (!challenge || new TextDecoder().decode(proof).trim() !== challenge) {
    throw new IngestionError(
      "Publisher challenge did not match seed-bible-verification.txt."
    );
  }
  const manifest = await read(source, MANIFEST_LIMIT);
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(manifest)
    );
  } catch {
    throw new IngestionError("Invalid extension set JSON.");
  }
}

// A verified set must also point at code controlled by that publisher.
async function readPublishedExtension(
  input: SubmissionSource,
  deps: IngestDependencies,
  read: typeof downloadAsset
) {
  const { source, id, publisherId } = input;
  const manifestUrl = checkedUrl(source);
  if (!id.trim() || /[#/?\\]/.test(id) || !publisherId) {
    throw new IngestionError("Provide a declared extension ID and publisher.");
  }
  const recordsOrigin = new URL(deps.recordsOrigin).origin;
  const fileOrigins = (deps.fileOrigins ?? [recordsOrigin]).map(
    (origin) => new URL(origin).origin
  );
  const records = manifestUrl.origin === recordsOrigin;
  if (!records && fileOrigins.includes(manifestUrl.origin))
    throw new IngestionError(
      "Submit the published data URL for a CasualOS release."
    );
  const data = records
    ? await readRecordSet(manifestUrl, input, deps.readData)
    : await readIndependentSet(source, deps.challenge, read);
  const set = setSchema.safeParse(data).data;
  const matches = set?.extensions.filter((item) => item.meta.id === id) ?? [];
  const entry = matches[0];
  if (!entry || matches.length !== 1) {
    throw new IngestionError(
      "Publish one extension matching the submitted ID."
    );
  }
  const bundle = checkedUrl(entry.url, manifestUrl);
  if (records) {
    if (
      !fileOrigins.includes(bundle.origin) ||
      extensionSource(bundle.href) !==
        bundle.origin + "/" + encodeURIComponent(publisherId) + "/"
    ) {
      throw new IngestionError(
        "Use a bundle from the publisher's file record."
      );
    }
  } else if (extensionSource(bundle.href) !== extensionSource(source)) {
    throw new IngestionError(
      "Serve the bundle beside the verified extension set."
    );
  }
  return { meta: entry.meta, bundle, manifestUrl };
}

export async function ingest(
  input: SubmissionSource,
  deps: IngestDependencies
) {
  const { id, publisherId } = input;
  const read = boundedReader(deps.download);
  const { meta, bundle, manifestUrl } = await readPublishedExtension(
    input,
    deps,
    read
  );
  meta.id = sourcedExtensionId(bundle.href, id);
  if (meta.icon !== undefined)
    meta.icon = checkedUrl(meta.icon, manifestUrl).href;
  for (const shot of meta.screenshots ?? [])
    shot.src = checkedUrl(shot.src, manifestUrl).href;
  const release = parseRegistryRelease({
    schemaVersion: 1,
    id: meta.id,
    publisherId,
    releaseId: "0".repeat(64),
    extension: { url: bundle.href, meta },
  });
  if (!release)
    throw new IngestionError(
      "Check the release version, integrity, translations, permissions, settings and media metadata."
    );
  release.releaseId = registryReleaseId(release);
  for (const { caption } of release.extension.meta.screenshots ?? []) {
    if (caption && !release.extension.meta.translations.en[caption]?.trim()) {
      throw new IngestionError(
        "Provide an English translation for every screenshot caption."
      );
    }
  }
  const screenshots = new Set(meta.screenshots?.map((shot) => shot.src));
  if (screenshots.has(bundle.href) || meta.icon === bundle.href) {
    throw new IngestionError("Use separate URLs for the bundle and its media.");
  }

  const code = await read(bundle.href, BUNDLE_LIMIT);
  const integrity = release.extension.meta.integrity;
  const algorithm = integrity.slice(0, integrity.indexOf("-"));
  if (
    algorithm + "-" + createHash(algorithm).update(code).digest("base64") !==
    integrity
  ) {
    throw new IngestionError(
      "Bundle integrity mismatch. Republish the extension and try again."
    );
  }
  const assets = [{ url: bundle.href, bytes: code, type: "text/javascript" }];
  // Capture each URL once, even if several screenshots reuse the same file.
  if (meta.icon) {
    const bytes = await read(meta.icon, 256 * 1024 - 1);
    const iconOnly = !screenshots.has(meta.icon);
    assets.push(await validateImage(meta.icon, bytes, iconOnly));
    screenshots.delete(meta.icon);
  }
  for (const src of screenshots) {
    const bytes = await read(src, 1024 * 1024 - 1);
    assets.push(await validateImage(src, bytes, false));
  }
  return { release, assets };
}
