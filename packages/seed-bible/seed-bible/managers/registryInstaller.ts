import type { UploadedExtension } from "./ExtensionManager";
import type { SandboxStorage } from "./ExtensionSandboxStorage";
import type { ExtensionRegistry } from "./extensionRegistry";
import {
  isRegistrySource,
  parseRegistrySource,
  type RegistryPin,
  type createExtensionSources,
} from "./extensionSources";

interface InstallerOptions {
  registry?: ExtensionRegistry;
  sources: ReturnType<typeof createExtensionSources>;
  hidden: (id: string) => boolean;
  awaitProfileLoaded: () => void | Promise<void>;
  isPending: (id: string) => boolean;
  isInstalled: (id: string) => boolean;
  trackInstallation: (
    id: string,
    pending: Promise<boolean>
  ) => Promise<boolean>;
  isSatisfiedDependency: (id: string) => boolean;
  applyRelease: (
    uploaded: UploadedExtension,
    pin: RegistryPin
  ) => Promise<boolean>;
  onInstalled: (id: string) => void | Promise<void>;
}

interface ProvisionalSession {
  start: () => Promise<void> | undefined;
  isCurrent: () => boolean;
  rollback: () => void;
}

export function createRegistryInstaller({
  registry,
  sources,
  hidden,
  awaitProfileLoaded,
  isPending,
  isInstalled,
  trackInstallation,
  isSatisfiedDependency,
  applyRelease,
  onInstalled,
}: InstallerOptions) {
  const runningReleases = new Map<string, string>();
  const installing = new Set<string>();

  // A canceled session no longer owns its slot. Only the current session
  // may commit startup writes or bring back the previous frame.
  async function activate(
    extensionId: string,
    registryPin: RegistryPin,
    staged: ReturnType<SandboxStorage["stage"]>,
    { start, isCurrent, rollback }: ProvisionalSession
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = start();
      if (!ready) {
        throw new Error("The registry extension could not start.");
      }
      await Promise.race([
        ready,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Extension startup timed out.")),
            30_000
          );
        }),
      ]);
      if (!installing.has(extensionId) || !isCurrent()) {
        throw new Error("Registry installation canceled.");
      }
      sources.commitRegistryRelease(extensionId, registryPin, staged.commit);
      runningReleases.set(extensionId, registryPin.releaseId);
    } catch (err) {
      staged.discard();
      if (isCurrent()) rollback();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // A new install must match a live listing. On restart only, a previously
  // installed immutable release can still run after an unlist or failed update.
  const runRegistryInstall = async (
    id: string,
    expectedReleaseId?: string,
    restore?: RegistryPin
  ) => {
    if (!registry?.recordName || isPending(id)) return false;
    const recordName = registry.recordName;
    const stillWanted = () => installing.has(id);
    const apply = async (
      extension: UploadedExtension,
      pin: RegistryPin,
      mode: "current" | "fallback"
    ) => {
      if (
        !stillWanted() ||
        !(await applyRelease(extension, pin)) ||
        !stillWanted()
      )
        return false;
      // A fallback is already installed. Only a current approval can
      // replace direct provenance or record a new installation.
      if (mode === "current") await onInstalled(id);
      return true;
    };

    const install = async () => {
      await awaitProfileLoaded();
      const source = sources.read()[id];
      const pin = parseRegistrySource(source);
      if (isRegistrySource(source) && pin?.recordName !== recordName)
        return false;
      if (
        restore &&
        (restore.recordName !== recordName ||
          restore.releaseId !== pin?.releaseId)
      )
        return false;
      if (!restore && hidden(id)) return false;
      const current = await registry.getCurrentRelease(id, expectedReleaseId);
      if (!stillWanted()) return false;
      if (current && (!pin || current.publisherId === pin.publisherId)) {
        if (
          runningReleases.get(id) === current.releaseId &&
          pin?.releaseId === current.releaseId &&
          isInstalled(id)
        ) {
          return true;
        }
        const nextPin = {
          recordName,
          releaseId: current.releaseId,
          publisherId: current.publisherId,
        };
        if (await apply(current.extension, nextPin, "current")) return true;
      }
      if (
        !stillWanted() ||
        !restore ||
        isSatisfiedDependency(id) ||
        current?.releaseId === restore.releaseId
      )
        return false;
      const prior = await registry.getRelease(id, restore.releaseId);
      if (!prior || prior.publisherId !== restore.publisherId) return false;
      return apply(prior.extension, restore, "fallback");
    };
    installing.add(id);
    return trackInstallation(
      id,
      install().finally(() => installing.delete(id))
    );
  };

  return {
    activate,
    install: (id: string, expectedReleaseId?: string) =>
      runRegistryInstall(id, expectedReleaseId),
    restore: (id: string, pin: RegistryPin) =>
      runRegistryInstall(id, undefined, pin),
    runningReleaseId: (id: string) => runningReleases.get(id),
    isRunning: (id: string) => runningReleases.has(id),
    isInstalling: (id: string) => installing.has(id),
    protectsSource: (id: string) => installing.has(id) || sources.hasPin(id),
    cancelOutside(target: ReadonlySet<string>, onCancel: (id: string) => void) {
      for (const id of installing) {
        if (target.has(id)) continue;
        installing.delete(id);
        onCancel(id);
      }
    },
    unload(id: string) {
      installing.delete(id);
      return runningReleases.delete(id);
    },
  };
}
