import { defineExtension } from "@packages/seed-bible/seed-bible/extensions";
import {
  createExtensionRegistry,
  LISTING_MARKER,
  RELEASE_MARKER,
  registryListingAddress,
  registryReleaseAddress,
} from "@packages/seed-bible/seed-bible/managers/extensionRegistry";
import {
  registryReleaseId,
  parseRegistryRelease,
  type RegistryListing,
} from "@packages/seed-bible/seed-bible/managers/extensionRegistrySchema";
import {
  parseRegistrySource,
  registrySource,
} from "@packages/seed-bible/seed-bible/managers/extensionSources";
import { sourced, useSandboxHarness } from "./sandboxHarness";

vi.mock(
  "@packages/seed-bible/seed-bible/i18n/I18nManager",
  async (original) => ({
    ...(await original<object>()),
    addTranslations: vi.fn(),
    i18n: { language: "en", on: () => {} },
  })
);

describe("registry installations", () => {
  const h = useSandboxHarness();
  const id = sourced("guide");
  const recordName = "store";
  const sources = () =>
    JSON.parse(localStorage.getItem("sb-extension-sources") ?? "{}");
  async function setup() {
    const main = vi.fn();
    const extension = await h.publish(defineExtension({ main }), {
      id: "guide",
      version: "1",
    });
    extension.meta.id = id;
    const snapshot = parseRegistryRelease({
      schemaVersion: 1,
      id,
      publisherId: "publisher",
      extension,
      releaseId: "0".repeat(64),
    })!;
    snapshot.releaseId = registryReleaseId(snapshot);
    const listing: RegistryListing = {
      schemaVersion: 1,
      kind: "hosted",
      id,
      version: "1",
      publisherId: "publisher",
      releaseId: snapshot.releaseId,
      translations: extension.meta.translations,
      editorial: { category: "visual" },
    };
    const builtin: RegistryListing = {
      schemaVersion: 1,
      kind: "builtin",
      id: "guide",
      editorial: { category: "study" },
    };
    let listed = true;
    const items = () =>
      [builtin, ...(listed ? [listing] : [])].map((data) => ({
        address: registryListingAddress(data.id),
        data,
        markers: [LISTING_MARKER],
      }));
    const getData = vi.fn(async (_record: string, address: string) => {
      if (address === registryReleaseAddress(snapshot.releaseId))
        return {
          success: true,
          recordName,
          data: snapshot,
          markers: [RELEASE_MARKER],
        };
      if (listed && address === registryListingAddress(id))
        return {
          success: true,
          recordName,
          data: listing,
          markers: [LISTING_MARKER],
        };
      return { success: false, errorCode: "data_not_found" };
    });
    const os = {
      getData,
      listDataByMarker: async () => ({
        success: true,
        recordName,
        items: items(),
        totalCount: items().length,
      }),
    };
    const registry = createExtensionRegistry(
      os as unknown as Parameters<typeof createExtensionRegistry>[0],
      recordName
    );
    const hidden = new Set<string>();
    const manager = h.createManager({
      registry,
      isExtensionHidden: (key) => hidden.has(key),
    });
    return {
      registry,
      manager,
      listing,
      main,
      getData,
      hidden,
      extension,
      unlist: () => {
        listed = false;
      },
    };
  }

  it("downloads the approved archive while retaining the publisher consent identity", async () => {
    const { registry, listing, extension, manager, main } = await setup();
    registry.archiveOrigin = "https://archive.example.org";
    const original = await fetch(extension.url);
    const download = vi.mocked(fetch);
    download.mockReset().mockImplementation(async (url) => {
      if (url === "https://archive.example.org/bundles/" + listing.releaseId)
        return original;
      throw new Error("Publisher file was removed.");
    });
    expect(await manager.installRegistryExtension(id)).toBe(true);
    expect(main).toHaveBeenCalledOnce();
    expect(h.consent).toHaveBeenCalledWith(
      expect.objectContaining({ sourceHost: new URL(extension.url).host })
    );
    expect(download).not.toHaveBeenCalledWith(extension.url, expect.anything());
  });

  it("merges only present built-ins and listed hosted identities without executing anything", async () => {
    const { registry, manager, main, hidden, getData } = await setup();
    await registry.refresh();
    expect(manager.getRegistryCatalog().map((item) => item.id)).toEqual([id]);
    await manager.loadExtensionSet(
      {
        id: "bundle",
        extensions: [
          {
            import: async () => ({ default: () => {} }),
            meta: {
              id: "guide",
              translations: { en: { title: "Guide", description: "" } },
            },
          },
        ],
      },
      () => false
    );
    expect(manager.getRegistryCatalog().map((item) => item.id)).toEqual([
      "guide",
      id,
    ]);
    expect(main).not.toHaveBeenCalled();
    hidden.add(id);
    expect(manager.getRegistryCatalog().map((item) => item.id)).toEqual([
      "guide",
    ]);
    expect(await manager.installRegistryExtension(id)).toBe(false);
    expect(getData).not.toHaveBeenCalled();
  });

  it("requires fresh confirmation and ignores stale offers", async () => {
    const { registry, manager, unlist, main } = await setup();
    await registry.refresh();
    expect(await manager.installRegistryExtension(id, "b".repeat(64))).toBe(
      false
    );
    unlist();
    expect(await manager.installRegistryExtension(id)).toBe(false);
    expect(main).not.toHaveBeenCalled();
    expect(manager.getRegistryCatalog()).toEqual([]);
  });

  it("retains unlisted and hidden installations for management until removed", async () => {
    const { registry, manager, listing, unlist, hidden } = await setup();
    await registry.refresh();
    expect(await manager.installRegistryExtension(id, listing.releaseId)).toBe(
      true
    );
    expect(manager.getRegistryCatalog()).toHaveLength(1);
    hidden.add(id);
    expect(manager.getRegistryCatalog()[0]).toMatchObject({
      installed: true,
      discoverable: false,
      listing: null,
    });
    hidden.clear();
    unlist();
    await registry.refresh();
    expect(manager.getRegistryCatalog()[0]).toMatchObject({
      installed: true,
      discoverable: false,
      listing: null,
    });
    manager.unloadExtension(id);
    await vi.waitFor(() => expect(manager.getRegistryCatalog()).toEqual([]));
    expect(sources()[id]).toBeUndefined();
  });

  it("restores the saved release on reload and reconciliation after unlisting", async () => {
    const { manager, registry, main, listing, unlist } = await setup();
    await manager.installRegistryExtension(id);
    expect(parseRegistrySource(sources()[id])).toEqual({
      recordName,
      publisherId: "publisher",
      releaseId: listing.releaseId,
    });
    unlist();
    h.reload(id);
    const restored = h.createManager({ registry });
    await restored.loadSavedExtensions();
    expect(main).toHaveBeenCalledTimes(2);
    await restored.reconcileInstalledExtensions([]);
    await restored.reconcileInstalledExtensions(null);
    expect(main).toHaveBeenCalledTimes(3);
  });

  it("syncs registry provenance through a profile and restores it on a clean device", async () => {
    const { manager, registry, main, unlist } = await setup();
    h.host.profile.value = { name: "Reader" };
    h.host.userId.value = "reader";
    await manager.installRegistryExtension(id);
    const pin = sources()[id];
    expect(h.host.profile.value.config).toMatchObject({
      extensionSources: { [id]: pin },
      installedExtensions: [id],
    });
    unlist();
    h.reload(id);
    localStorage.clear();
    h.createManager({ registry });
    await vi.waitFor(() => expect(main).toHaveBeenCalledTimes(2));
    expect(sources()[id]).toEqual(pin);
  });

  async function directSetup() {
    const base = await setup();
    const { manager } = base;
    const direct = vi.fn();
    const bundle = await h.publish(defineExtension({ main: direct }), {
      id: "guide",
      version: "2",
    });
    const link = "https://example.com/set.json";
    h.hostSet(link, [bundle]);
    await manager.discoverExtensionSet(link);
    await manager.loadExtension(bundle);
    await vi.waitFor(() => expect(direct).toHaveBeenCalledOnce());
    return { ...base, direct, link, bundle };
  }

  it("stops a provisional first install excluded by a customization", async () => {
    const { manager, main } = await setup();
    let resume!: () => void;
    main.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resume = resolve;
        })
    );
    const pending = manager.installRegistryExtension(id);
    await vi.waitFor(() => expect(main).toHaveBeenCalledOnce());
    await manager.reconcileInstalledExtensions([]);
    expect(h.frames).toHaveLength(0);
    resume();
    expect(await pending).toBe(false);
    expect(manager.sandboxPermissions.value[id]).toBeUndefined();
    expect(sources()[id]).toBeUndefined();
    expect(localStorage.getItem("sb-extension-grants")).toBeNull();
  });

  it("keeps the direct installation when the registry pin cannot be saved", async () => {
    const { manager, link } = await directSetup();
    expect(sources()[id]).toBe(link);
    const original = Storage.prototype.setItem;
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, k, v) {
        if (k === "sb-extension-sources") throw new Error("quota");
        original.call(this, k, v);
      });
    try {
      expect(await manager.installRegistryExtension(id)).toBe(false);
      expect(sources()[id]).toBe(link);
      expect(manager.sandboxPermissions.value[id]?.version).toBe("2");
      expect(h.frames).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([true, false])(
    "replaces direct code with a profile pin when unlisted (offline=%s)",
    async (offline) => {
      const { manager, listing, unlist, getData } = await directSetup();
      unlist();
      if (offline) getData.mockRejectedValue(new Error("offline"));
      const pin = registrySource({
        recordName,
        publisherId: "publisher",
        releaseId: listing.releaseId,
      });
      h.host.profile.value = {
        name: "Reader",
        config: { installedExtensions: [id], extensionSources: { [id]: pin } },
      };
      h.host.userId.value = "reader";
      await vi.waitFor(() => expect(sources()[id]).toBe(pin));
      if (offline) expect(h.frames).toHaveLength(0);
      else
        await vi.waitFor(() =>
          expect(manager.sandboxPermissions.value[id]?.version).toBe("1")
        );
    }
  );

  it("stops a remotely removed release and allows a fresh install", async () => {
    const { manager } = await setup();
    expect(await manager.installRegistryExtension(id)).toBe(true);
    h.host.profile.value = {
      name: "Reader",
      config: {
        installedExtensions: [],
        installedExtensionsMeta: {
          installedAtMs: {},
          updatedAtMs: Date.now() + 1000,
        },
      },
    };
    h.host.userId.value = "reader";
    await vi.waitFor(() => expect(sources()[id]).toBeUndefined());
    expect(h.frames).toHaveLength(0);
    expect(await manager.installRegistryExtension(id)).toBe(true);
    expect(sources()[id]).toBeDefined();
  });

  it("keeps a matching direct install separate until explicitly switched, then blocks replacement even without registry configuration", async () => {
    const { manager, registry, main, extension, link, direct, bundle } =
      await directSetup();
    await registry.refresh();
    expect(manager.getRegistryCatalog()[0]).toMatchObject({
      pin: null,
      installed: true,
    });
    expect(main).not.toHaveBeenCalled();
    expect(await manager.installRegistryExtension(id)).toBe(true);
    expect(main).toHaveBeenCalledOnce();
    await manager.discoverExtensionSet(link);
    expect(
      manager.getExtensions().find((entry) => entry.id === id)?.extension
    ).toEqual(extension);
    h.reload(id);
    const disabled = h.createManager();
    await disabled.loadSavedExtensions();
    await disabled.discoverExtensionSet(link);
    expect(await disabled.loadExtension(bundle)).toBe(false);
    expect(direct).toHaveBeenCalledOnce();
    expect(parseRegistrySource(sources()[id])?.recordName).toBe(recordName);
  });

  it.each(["registry:v1:invalid", "registry:v2:unknown"])(
    "keeps a hosted ID protected when its saved pin cannot be read (%s)",
    async (source) => {
      const { manager, extension, main, getData } = await setup();
      localStorage.setItem(
        "sb-extension-sources",
        JSON.stringify({ [id]: source })
      );
      expect(await manager.loadExtension(extension)).toBe(false);
      expect(await manager.installRegistryExtension(id)).toBe(false);
      expect(getData).not.toHaveBeenCalled();
      expect(main).not.toHaveBeenCalled();
      expect(sources()[id]).toBe(source);
    }
  );

  it("cancels the first install if removed during consent", async () => {
    const { manager, main } = await setup();
    h.consent.mockImplementationOnce(async () => {
      manager.unloadExtension(id);
      return true;
    });
    expect(await manager.installRegistryExtension(id)).toBe(false);
    expect(main).not.toHaveBeenCalled();
    expect(sources()[id]).toBeUndefined();
    expect(h.frames).toHaveLength(0);
  });

  it("does not launch an extension outside the newly active customization", async () => {
    const { manager, main } = await setup();
    h.consent.mockImplementationOnce(async () => {
      await manager.reconcileInstalledExtensions([]);
      return true;
    });
    expect(await manager.installRegistryExtension(id)).toBe(false);
    expect(main).not.toHaveBeenCalled();
    expect(sources()[id]).toBeUndefined();
  });

  it("retains a local pin when signing in to a profile with a stale direct link", async () => {
    const { manager, main } = await setup();
    await manager.installRegistryExtension(id);
    const pin = sources()[id];
    const link = "https://example.org/old-set.json";
    h.host.profile.value = {
      name: "Reader",
      config: { installedExtensions: [id], extensionSources: { [id]: link } },
    };
    h.host.userId.value = "reader";
    await vi.waitFor(() =>
      expect(h.host.profile.value?.config).toMatchObject({
        extensionSources: { [id]: pin },
      })
    );
    expect(main).toHaveBeenCalledOnce();
    expect(sources()[id]).toBe(pin);
    expect(fetch).not.toHaveBeenCalledWith(link, expect.anything());
  });

  it("removes pins for IDs uninstalled on another device before restoring", async () => {
    const { manager, registry } = await setup();
    await manager.installRegistryExtension(id);
    h.reload(id);
    h.host.profile.value = {
      name: "Reader",
      config: {
        installedExtensions: [],
        installedExtensionsMeta: {
          installedAtMs: {},
          updatedAtMs: Date.now() + 1000,
        },
      },
    };
    const restored = h.createManager({ registry });
    await restored.loadSavedExtensions();
    expect(sources()[id]).toBeUndefined();
    expect(restored.getRegistryCatalog()).toEqual([]);
  });

  it("preserves profile-only pins locally even if the registry is offline", async () => {
    const { manager, registry, getData } = await setup();
    await manager.installRegistryExtension(id);
    const pin = sources()[id];
    h.reload(id);
    localStorage.clear();
    h.host.profile.value = {
      name: "Reader",
      config: { installedExtensions: [id], extensionSources: { [id]: pin } },
    };
    getData.mockRejectedValue(new Error("offline"));
    const restored = h.createManager({ registry });
    await restored.loadSavedExtensions();
    expect(sources()[id]).toEqual(pin);
    expect(restored.getRegistryCatalog()[0]).toMatchObject({
      installed: true,
      discoverable: false,
    });
  });

  it("does not install hosted releases in native builds", async () => {
    const { registry, getData } = await setup();
    vi.stubEnv("MODE", "native");
    try {
      const manager = h.createManager({ registry });
      expect(await manager.installRegistryExtension(id)).toBe(false);
      expect(getData).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
