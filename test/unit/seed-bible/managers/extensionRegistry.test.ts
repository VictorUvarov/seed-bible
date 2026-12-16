import { safeLocalStorage } from "@packages/seed-bible/seed-bible/app/ssrEnv";
import {
  createExtensionRegistry,
  LISTING_MARKER,
  RELEASE_MARKER,
  registryListingAddress,
  registryReleaseAddress,
} from "@packages/seed-bible/seed-bible/managers/extensionRegistry";
import {
  registryReleaseId,
  type HostedRegistryListing,
  type RegistryListing,
} from "@packages/seed-bible/seed-bible/managers/extensionRegistrySchema";

const recordName = "test-catalog";
const id = "https://example.org/tools/#atlas";
const translations = { en: { title: "Atlas", description: "Places on a map" } };
const snapshot = {
  schemaVersion: 1,
  id,
  publisherId: "author",
  extension: {
    url: "https://example.org/tools/atlas.js",
    meta: {
      id,
      version: "1.0",
      integrity: `sha384-${"A".repeat(64)}`,
      translations,
    },
  },
} as const;
const releaseId = registryReleaseId(snapshot);
const release = { ...snapshot, releaseId };
const hosted: HostedRegistryListing = {
  schemaVersion: 1,
  id,
  kind: "hosted",
  version: "1.0",
  publisherId: "author",
  translations,
  releaseId,
  editorial: { category: "visual" },
};
const builtin: RegistryListing = {
  schemaVersion: 1,
  kind: "builtin",
  id: "atlas",
  editorial: { category: "study" },
};
function page(listings: RegistryListing[], totalCount = listings.length) {
  return {
    success: true,
    recordName,
    totalCount,
    items: listings.map((data) => ({
      data,
      address: registryListingAddress(data.id),
      markers: [LISTING_MARKER],
    })),
  };
}
function entry(data: unknown, marker = LISTING_MARKER) {
  return { success: true, recordName, data, markers: [marker] };
}

describe("extension registry", () => {
  const os = { listDataByMarker: vi.fn(), getData: vi.fn() };
  const create = () => createExtensionRegistry(os, recordName);
  beforeEach(() => {
    os.listDataByMarker.mockReset();
    os.getData.mockReset();
    const cache = new Map<string, string>();
    vi.spyOn(safeLocalStorage, "getItem").mockImplementation(
      (key) => cache.get(key) ?? null
    );
    vi.spyOn(safeLocalStorage, "setItem").mockImplementation((key, value) => {
      cache.set(key, value);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not read storage or contact the server when disabled", async () => {
    const registry = createExtensionRegistry(os, null);
    expect(registry.status.value).toBe("disabled");
    expect(await registry.refresh()).toBe(false);
    expect(await registry.getCurrentRelease(id)).toBeNull();
    expect(await registry.getRelease(id, releaseId)).toBeNull();
    expect(safeLocalStorage.getItem).not.toHaveBeenCalled();
    expect(os.getData).not.toHaveBeenCalled();
    expect(os.listDataByMarker).not.toHaveBeenCalled();
  });

  it.each([2, 3])(
    "reads all pages with a second-page total of %i and coalesces concurrent refreshes",
    async (total) => {
      const last = { ...builtin, id: "more" };
      os.listDataByMarker
        .mockResolvedValueOnce(page([builtin], 3))
        .mockResolvedValueOnce(page([hosted], total))
        .mockResolvedValueOnce(page([last], total === 2 ? 1 : 3));
      const registry = create();
      expect(registry.status.value).toBe("idle");
      const request = registry.refresh();
      expect(registry.status.value).toBe("loading");
      expect(registry.refresh()).toBe(request);
      expect(await request).toBe(true);
      expect(os.listDataByMarker.mock.calls).toEqual([
        [recordName, LISTING_MARKER, undefined],
        [recordName, LISTING_MARKER, registryListingAddress(builtin.id)],
        [recordName, LISTING_MARKER, registryListingAddress(id)],
      ]);
      expect(registry.listings.value).toEqual([builtin, hosted, last]);
      expect(registry.status.value).toBe("ready");
      expect(os.getData).not.toHaveBeenCalled();
      const restored = create();
      expect(restored.listings.value).toEqual(registry.listings.value);
      expect(restored.status.value).toBe("stale");
      expect(createExtensionRegistry(os, "other").listings.value).toEqual([]);
    }
  );

  it("keeps only complete snapshots through a failed page, retry and empty refresh", async () => {
    os.listDataByMarker
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page([hosted]))
      .mockResolvedValueOnce(page([builtin], 2))
      .mockResolvedValueOnce({ success: false, errorCode: "server_error" })
      .mockResolvedValueOnce(page([]));
    const registry = create();
    expect(await registry.refresh()).toBe(false);
    expect(registry.status.value).toBe("error");
    expect(await registry.refresh()).toBe(true);
    expect(await registry.refresh()).toBe(false);
    expect(registry.status.value).toBe("stale");
    expect(registry.listings.value).toEqual([hosted]);
    expect(create().listings.value).toEqual([hosted]);
    expect(await registry.refresh()).toBe(true);
    expect(create().listings.value).toEqual([]);
    expect(registry.status.value).toBe("ready");
  });

  it.each([
    page([hosted, hosted]),
    page([], 1),
    { ...page([hosted]), recordName: "wrong" },
    {
      ...page([hosted]),
      items: [{ ...page([hosted]).items[0], address: "wrong" }],
    },
    {
      ...page([hosted]),
      items: [{ ...page([hosted]).items[0], markers: ["private"] }],
    },
    {
      ...page([hosted]),
      items: [
        { ...page([hosted]).items[0], data: { ...hosted, schemaVersion: 2 } },
      ],
    },
  ])(
    "rejects duplicate, incomplete, mislabeled or malformed pages %#",
    async (invalid) => {
      os.listDataByMarker.mockResolvedValueOnce(invalid);
      expect(await create().refresh()).toBe(false);
      expect(safeLocalStorage.setItem).not.toHaveBeenCalled();
    }
  );

  it("ignores an invalid cache and can refresh when storage is full", async () => {
    vi.mocked(safeLocalStorage.getItem).mockReturnValue(
      JSON.stringify([hosted, {}])
    );
    vi.mocked(safeLocalStorage.setItem).mockImplementation(() => {
      throw new Error("full");
    });
    os.listDataByMarker.mockResolvedValueOnce(page([builtin]));
    const registry = create();
    expect(registry.listings.value).toEqual([]);
    expect(await registry.refresh()).toBe(true);
    expect(registry.listings.value).toEqual([builtin]);
  });

  it("blocks new installs when confirmation fails, keeping the cached catalog", async () => {
    os.listDataByMarker.mockResolvedValueOnce(page([hosted]));
    await create().refresh();
    os.getData.mockRejectedValueOnce(new Error("offline"));
    const registry = create();
    expect(await registry.getCurrentRelease(id)).toBeNull();
    expect(registry.listings.value).toEqual([hosted]);
    expect(os.getData).toHaveBeenCalledTimes(1);
  });

  it("does not revive an unlisted entry from an earlier in-flight page", async () => {
    const deferred = Promise.withResolvers<ReturnType<typeof page>>();
    os.listDataByMarker
      .mockResolvedValueOnce(page([hosted]))
      .mockReturnValueOnce(deferred.promise);
    os.getData.mockResolvedValueOnce({
      success: false,
      errorCode: "data_not_found",
    });
    const registry = create();
    await registry.refresh();
    const pending = registry.refresh();
    expect(await registry.getCurrentRelease(id)).toBeNull();
    deferred.resolve(page([hosted, builtin]));
    await pending;
    expect(registry.listings.value).toEqual([builtin]);
    expect(create().listings.value).toEqual([builtin]);
    os.getData.mockResolvedValueOnce(entry(release, RELEASE_MARKER));
    expect(await registry.getRelease(id, releaseId)).toEqual(release);
  });

  it("ignores a delayed confirmation after a newer catalog refresh", async () => {
    const pending = Promise.withResolvers<ReturnType<typeof entry>>();
    os.getData.mockReturnValueOnce(pending.promise);
    const newer = { ...hosted, version: "2", releaseId: "a".repeat(64) };
    os.listDataByMarker.mockResolvedValueOnce(page([newer]));
    const registry = create();
    const request = registry.confirm(id);
    await registry.refresh();
    pending.resolve(entry(hosted));
    expect(await request).toBeNull();
    expect(registry.listings.value).toEqual([newer]);
    expect(create().listings.value).toEqual([newer]);
  });

  it("does not overlay an older confirmation onto a pending refresh that removes the listing", async () => {
    const pending = Promise.withResolvers<ReturnType<typeof entry>>();
    const sweep = Promise.withResolvers<ReturnType<typeof page>>();
    os.getData.mockReturnValueOnce(pending.promise);
    os.listDataByMarker.mockReturnValueOnce(sweep.promise);
    const registry = create();
    const request = registry.confirm(id);
    const refresh = registry.refresh();
    pending.resolve(entry(hosted));
    await request;
    sweep.resolve(page([]));
    await refresh;
    expect(registry.listings.value).toEqual([]);
    expect(create().listings.value).toEqual([]);
  });

  it.each([true, false])(
    "orders overlapping confirmations by request time (newer withdrawal: %s)",
    async (withdraw) => {
      const pending = Promise.withResolvers<unknown>();
      const removed = { success: false, errorCode: "data_not_found" };
      const newer = { ...hosted, version: "2", releaseId: "a".repeat(64) };
      os.getData
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(withdraw ? removed : entry(newer));
      os.listDataByMarker.mockResolvedValueOnce(page([hosted]));
      const registry = create();
      await registry.refresh();
      const request = registry.confirm(id);
      await registry.confirm(id);
      pending.resolve(withdraw ? entry(hosted) : removed);
      expect(await request).toBeNull();
      expect(registry.listings.value).toEqual(withdraw ? [] : [newer]);
      expect(create().listings.value).toEqual(registry.listings.value);
    }
  );

  it("rejects a release withdrawn while its snapshot is loading", async () => {
    const pending = Promise.withResolvers<ReturnType<typeof entry>>();
    os.getData
      .mockResolvedValueOnce(entry(hosted))
      .mockReturnValueOnce(pending.promise);
    os.listDataByMarker.mockResolvedValueOnce(page([]));
    const registry = create();
    const request = registry.getCurrentRelease(id);
    await vi.waitFor(() => expect(os.getData).toHaveBeenCalledTimes(2));
    await registry.refresh();
    pending.resolve(entry(release, RELEASE_MARKER));
    expect(await request).toBeNull();
  });

  it("confirms the listing before resolving exactly its approved snapshot", async () => {
    os.getData
      .mockResolvedValueOnce(entry(hosted))
      .mockResolvedValueOnce(entry(release, RELEASE_MARKER));
    expect(await create().getCurrentRelease(id, releaseId)).toEqual(release);
    expect(os.getData.mock.calls).toEqual([
      [recordName, registryListingAddress(id)],
      [recordName, registryReleaseAddress(releaseId)],
    ]);
  });

  it.each([
    entry(hosted, "private"),
    entry({ ...hosted, id: "https://other.org/#atlas" }),
    entry({ ...hosted, releaseId: "a".repeat(64) }),
  ])(
    "never loads code for an unlisted, wrong or superseded listing %#",
    async (listing) => {
      os.getData.mockResolvedValueOnce(listing);
      expect(await create().getCurrentRelease(id, releaseId)).toBeNull();
      expect(os.getData).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [entry(hosted), entry(release, "private")],
    [
      entry({ ...hosted, publisherId: "another" }),
      entry(release, RELEASE_MARKER),
    ],
    [entry({ ...hosted, version: "2" }), entry(release, RELEASE_MARKER)],
    [
      entry(hosted),
      entry(
        {
          ...release,
          extension: {
            ...snapshot.extension,
            url: "https://example.org/tools/changed.js",
          },
        },
        RELEASE_MARKER
      ),
    ],
  ])(
    "rejects private, inconsistent or mutated release snapshots %#",
    async (listing, saved) => {
      os.getData.mockResolvedValueOnce(listing).mockResolvedValueOnce(saved);
      expect(await create().getCurrentRelease(id)).toBeNull();
    }
  );
});
