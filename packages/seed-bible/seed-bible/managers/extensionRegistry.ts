import { batch, signal, type ReadonlySignal } from "@preact/signals";
import hash from "hash.js";
import { safeLocalStorage } from "../app/ssrEnv";
import type { CasualOSManager } from "./OsManager";
import {
  parseRegistryListing,
  parseRegistryRelease,
  verifyRegistryRelease,
  type RegistryListing,
  type RegistryRelease,
} from "./extensionRegistrySchema";

export const LISTING_MARKER = "publicRead:extensions";
export const RELEASE_MARKER = "publicRead:extension-releases";

// Keep even long sourced IDs within the record's 512-character address limit.
export const registryListingAddress = (id: string) =>
  `listing/${hash.sha256().update(id).digest("hex")}`;
export const registryReleaseAddress = (releaseId: string) =>
  `release/${releaseId}`;

export type RegistryStatus =
  | "disabled"
  | "idle"
  | "loading"
  | "ready"
  | "stale"
  | "error";

export interface ExtensionRegistry {
  recordName: string | null;
  archiveOrigin?: string | null;
  listings: ReadonlySignal<readonly RegistryListing[]>;
  status: ReadonlySignal<RegistryStatus>;
  refresh(): Promise<boolean>;
  /** Always reads the registry, even when a cached listing is available. */
  confirm(id: string): Promise<RegistryListing | null>;
  /** Restore a previously approved release, including after unlisting. */
  getRelease(id: string, releaseId: string): Promise<RegistryRelease | null>;
  /** Confirm current approval before offering a new install or update. */
  getCurrentRelease(
    id: string,
    expectedReleaseId?: string
  ): Promise<RegistryRelease | null>;
}

function readIndex(key: string): RegistryListing[] | null {
  try {
    const stored: unknown = JSON.parse(safeLocalStorage.getItem(key) ?? "null");
    if (!Array.isArray(stored)) return null;
    const index = new Map<string, RegistryListing>();
    for (const item of stored) {
      const listing = parseRegistryListing(item);
      if (!listing || index.has(listing.id)) return null;
      index.set(listing.id, listing);
    }
    return [...index.values()];
  } catch {
    return null;
  }
}

type Records = Pick<CasualOSManager, "listDataByMarker" | "getData">;

/** Load an immutable snapshot by digest, including a historical review whose
 * address was too long to include the extension ID. Never executes its code. */
export async function readRegistryRelease(
  os: Pick<Records, "getData">,
  recordName: string | null,
  releaseId: string
) {
  if (!recordName || !/^[a-f0-9]{64}$/.test(releaseId)) return null;
  try {
    const result = await os.getData(
      recordName,
      registryReleaseAddress(releaseId)
    );
    if (
      !result.success ||
      result.recordName !== recordName ||
      !result.markers.includes(RELEASE_MARKER)
    )
      return null;
    const release = parseRegistryRelease(result.data);
    return release &&
      release.releaseId === releaseId &&
      (await verifyRegistryRelease(release))
      ? release
      : null;
  } catch {
    return null;
  }
}

async function fetchIndex(os: Records, recordName: string) {
  const index = new Map<string, RegistryListing>();
  let cursor: string | undefined;
  let total: number | undefined;
  do {
    const page = await os.listDataByMarker(recordName, LISTING_MARKER, cursor);
    if (!page.success || page.recordName !== recordName) return null;
    // Stores can count all matching rows or only those after the cursor.
    // Stop at the initial count so a shrinking remainder can't truncate a sweep.
    total ??= page.totalCount;
    if (
      !Number.isSafeInteger(total) ||
      total < 0 ||
      (page.totalCount !== total && page.totalCount !== total - index.size) ||
      (page.items.length === 0 && index.size !== total)
    )
      return null;
    for (const item of page.items) {
      const listing = parseRegistryListing(item.data);
      if (
        !listing ||
        !item.markers.includes(LISTING_MARKER) ||
        item.address !== registryListingAddress(listing.id) ||
        index.has(listing.id)
      )
        return null;
      index.set(listing.id, listing);
      cursor = item.address;
    }
  } while (index.size < total);
  return index.size === total ? index : null;
}

declare const __EXTENSION_REGISTRY_ARCHIVE__: string | null;
declare const __EXTENSION_REGISTRY_RECORD__: string | null | undefined;

export function createExtensionRegistry(
  os: Records,
  recordName: string | null = typeof __EXTENSION_REGISTRY_RECORD__ === "string"
    ? __EXTENSION_REGISTRY_RECORD__
    : null,
  archiveOrigin: string | null = typeof __EXTENSION_REGISTRY_ARCHIVE__ ===
  "string"
    ? __EXTENSION_REGISTRY_ARCHIVE__
    : null
): ExtensionRegistry {
  const key = `seed-bible:extension-registry:v1:${recordName}`;
  const cached = recordName ? readIndex(key) : null;
  let hasIndex = cached !== null;
  const listings = signal<readonly RegistryListing[]>(cached ?? []);
  const status = signal<RegistryStatus>(
    !recordName ? "disabled" : cached ? "stale" : "idle"
  );
  let pending: Promise<boolean> | undefined;
  // Order successful reads by when they started. A slow response must not
  // undo a newer approval or withdrawal, even across a paginated refresh.
  let sequence = 0;
  let lastRefresh = 0;
  const confirmations = new Map<
    string,
    { request: number; listing: RegistryListing | null }
  >();

  function publish(items: RegistryListing[]) {
    listings.value = items;
    hasIndex = true;
    try {
      safeLocalStorage.setItem(key, JSON.stringify(items));
    } catch {
      // A valid catalog is still usable in memory if storage is unavailable.
    }
  }

  function refresh(): Promise<boolean> {
    if (!recordName) return Promise.resolve(false);
    if (pending) return pending;
    const request = ++sequence;
    pending = fetchIndex(os, recordName)
      .catch(() => null)
      .then((index) => {
        batch(() => {
          if (index) {
            lastRefresh = request;
            for (const [id, confirmation] of confirmations) {
              if (confirmation.request < request) confirmations.delete(id);
              else if (confirmation.listing)
                index.set(id, confirmation.listing);
              else index.delete(id);
            }
            publish([...index.values()]);
            status.value = "ready";
          } else {
            status.value = hasIndex ? "stale" : "error";
          }
          pending = undefined;
        });
        return index !== null;
      });
    status.value = "loading";
    return pending;
  }

  async function confirm(id: string): Promise<RegistryListing | null> {
    if (!recordName) return null;
    const request = ++sequence;
    try {
      const result = await os.getData(recordName, registryListingAddress(id));
      if (
        request < lastRefresh ||
        request < (confirmations.get(id)?.request ?? 0)
      )
        return null;
      let listing: RegistryListing | null = null;
      if (result.success) {
        if (result.recordName !== recordName) return null;
        if (result.markers.includes(LISTING_MARKER)) {
          listing = parseRegistryListing(result.data);
          if (listing?.id !== id) return null;
        }
      } else if (result.errorCode !== "data_not_found") {
        return null;
      }
      confirmations.set(id, { request, listing });
      const items = listings.peek();
      if (items.some((item) => item.id === id)) {
        publish(
          listing
            ? items.map((item) => (item.id === id ? listing : item))
            : items.filter((item) => item.id !== id)
        );
      }
      return listing;
    } catch {
      return null;
    }
  }

  async function getRelease(id: string, releaseId: string) {
    const release = await readRegistryRelease(os, recordName, releaseId);
    return release?.id === id ? release : null;
  }

  async function getCurrentRelease(id: string, expectedReleaseId?: string) {
    const listing = await confirm(id);
    if (
      listing?.kind !== "hosted" ||
      (expectedReleaseId !== undefined &&
        listing.releaseId !== expectedReleaseId)
    )
      return null;
    const release = await getRelease(id, listing.releaseId);
    // The snapshot fetch can overlap a withdrawal or a newer approval.
    const confirmation = confirmations.get(id);
    const latest = confirmation
      ? confirmation.listing
      : listings.peek().find((item) => item.id === id);
    return release &&
      latest?.kind === "hosted" &&
      latest.releaseId === listing.releaseId &&
      latest.publisherId === listing.publisherId &&
      latest.version === listing.version &&
      release.publisherId === listing.publisherId &&
      release.extension.meta.version === listing.version
      ? release
      : null;
  }

  return {
    recordName,
    archiveOrigin,
    listings,
    status,
    refresh,
    confirm,
    getRelease,
    getCurrentRelease,
  };
}
