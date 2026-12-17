// @vitest-environment node
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { describe, it, expect, vi } from "vitest";
import sharp from "sharp";
import {
  challengeURL,
  downloadAsset,
  ingest,
} from "../../../server/registry/ingest";
import { verifyRegistryRelease } from "../../../packages/seed-bible/seed-bible/managers/extensionRegistrySchema";

const { lookup, get } = vi.hoisted(() => ({ lookup: vi.fn(), get: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ get }));

const recordsOrigin = "https://auth.example.com";
const files = "https://files.example.com";
const publisherId = "publisher";
const source = "https://example.com/guides/extension-set.json";
const recordsSource =
  recordsOrigin +
  "/api/v2/records/data?recordName=publisher&address=extension-sets%2Fatlas";
const id = "atlas";
const challenge = "verify-publisher";
const code = Buffer.from("throw new Error('submitted code must never run');");
const integrity =
  "sha384-" + createHash("sha384").update(code).digest("base64");

function fixture(records = false) {
  const input = { source: records ? recordsSource : source, id, publisherId };
  const entry = {
    url: records ? files + "/publisher/atlas.js" : "./atlas.js",
    meta: {
      id,
      version: "1",
      integrity,
      translations: { en: { title: "Atlas", description: "Maps" } },
    } as Record<string, unknown>,
  };
  const set = { id, extensions: [entry] };
  const readData = vi.fn(async () => ({ publisherId, data: set }));
  const download = vi.fn(async (url: string): Promise<Uint8Array> => {
    if (url === source) return Buffer.from(JSON.stringify(set));
    if (url === challengeURL(source)) return Buffer.from(challenge + "\n");
    if (url === new URL(entry.url, input.source).href) return code;
    throw new Error("Unexpected download");
  });
  const deps = {
    recordsOrigin,
    fileOrigins: [files],
    challenge,
    readData,
    download,
  };
  return { set, entry, input, deps, run: () => ingest(input, deps) };
}

describe("registry ingestion", () => {
  it("proves directory control and freezes relative links and bytes without execution", async () => {
    const { entry, run, deps } = fixture();
    entry.meta.icon = "./icon.svg";
    entry.meta.screenshots = [{ src: "./map.png" }];
    const image = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    deps.download
      .mockResolvedValueOnce(Buffer.from(challenge))
      .mockResolvedValueOnce(
        Buffer.from(JSON.stringify({ id, extensions: [entry] }))
      )
      .mockResolvedValueOnce(code)
      .mockResolvedValueOnce(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'
        )
      )
      .mockResolvedValueOnce(image);
    const { release, assets } = await run();
    expect(deps.download.mock.calls.map((call) => call[0])).toEqual([
      "https://example.com/guides/seed-bible-verification.txt",
      source,
      "https://example.com/guides/atlas.js",
      "https://example.com/guides/icon.svg",
      "https://example.com/guides/map.png",
    ]);
    expect(release.id).toBe("https://example.com/guides/#atlas");
    expect(await verifyRegistryRelease(release)).toBe(true);
    expect(assets.map((a) => a.type)).toEqual([
      "text/javascript",
      "image/png",
      "image/png",
    ]);
    expect(assets[0]?.bytes).toEqual(code);
    expect(await sharp(assets[1]!.bytes).metadata()).toMatchObject({
      format: "png",
    });
    expect(assets[2]?.bytes).toEqual(image);
  });

  it("requires one unambiguous entry in a multi-extension set", async () => {
    const { entry, set, run } = fixture();
    set.extensions.unshift({ ...entry, meta: { id: "other" } });
    expect((await run()).release.id).toBe("https://example.com/guides/#atlas");
    set.extensions.push(entry);
    await expect(run()).rejects.toThrow(/one extension/);
  });

  it("captures a shared icon and screenshot once and rejects a media URL that aliases code", async () => {
    const { entry, run, deps } = fixture(true);
    const src = files + "/publisher/map.png";
    entry.meta.icon = src;
    entry.meta.screenshots = [{ src }, { src }];
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    deps.download.mockResolvedValueOnce(code).mockResolvedValueOnce(png);
    expect((await run()).assets).toHaveLength(2);
    expect(deps.download).toHaveBeenCalledTimes(2);
    entry.meta.icon = entry.url;
    await expect(run()).rejects.toThrow(/separate URLs/);
  });

  it("repeats a release digest only for identical manifests", async () => {
    const { run, entry } = fixture();
    const first = await run();
    expect((await run()).release.releaseId).toBe(first.release.releaseId);
    entry.meta.permissions = ["reading:selection"];
    expect((await run()).release.releaseId).not.toBe(first.release.releaseId);
  });

  it("checks the published record and its trusted publisher before fetching the bundle", async () => {
    const { deps, run } = fixture(true);
    expect((await run()).release.id).toBe(files + "/publisher/#atlas");
    expect(deps.readData).toHaveBeenCalledWith(
      publisherId,
      "extension-sets/atlas"
    );
    expect(deps.download).toHaveBeenCalledTimes(1);
  });

  it("checks the serialized manifest size independently of the Records envelope", async () => {
    const { entry, run, deps } = fixture(true);
    entry.meta.extra = "à".repeat(128 * 1024);
    await expect(run()).rejects.toThrow(/Manifest exceeds/);
    expect(deps.download).not.toHaveBeenCalled();
  });

  it("denies a different user, mismatched provenance and a bundle from another publisher", async () => {
    const { deps, run, input, entry } = fixture(true);
    input.publisherId = "other";
    await expect(run()).rejects.toThrow(/own record/);
    input.publisherId = publisherId;
    deps.readData.mockResolvedValueOnce({
      publisherId: "other",
      data: { id, extensions: [entry] },
    });
    await expect(run()).rejects.toThrow(/identify you/);
    entry.url = files + "/other/guide.js";
    await expect(run()).rejects.toThrow(/file record/);
    entry.url = "https://another.example.com/publisher/guide.js";
    await expect(run()).rejects.toThrow(/file record/);
    input.source = files + "/publisher/extension-set.json";
    await expect(run()).rejects.toThrow(/data URL/);
    expect(deps.download).not.toHaveBeenCalled();
  });

  it("rejects the wrong challenge and a bundle outside the verified directory", async () => {
    const { deps, run, entry } = fixture();
    deps.download.mockResolvedValueOnce(Buffer.from("wrong"));
    await expect(run()).rejects.toThrow(/challenge/);
    expect(deps.download).toHaveBeenCalledTimes(1);
    entry.url = "../other/guide.js";
    await expect(run()).rejects.toThrow(/beside/);
  });

  it.each([
    { integrity: undefined },
    { version: "" },
    { screenshots: [{ src: "./map.png", caption: "missing" }] },
    { permissions: ["unknown"] },
    { autoinstall: true },
  ])(
    "checks release metadata before downloading $integrity",
    async (invalid) => {
      const { entry, deps, run } = fixture();
      Object.assign(entry.meta, invalid);
      await expect(run()).rejects.toThrow(/version, integrity/);
      expect(deps.download).toHaveBeenCalledTimes(2);
    }
  );

  it("rejects malformed images and insecure media URLs", async () => {
    const { entry, deps, run } = fixture(true);
    entry.meta.screenshots = [{ src: "http://example.com/guide.png" }];
    await expect(run()).rejects.toThrow(/HTTPS/);
    entry.meta.screenshots = [{ src: "https://example.com/guide.png" }];
    deps.download
      .mockResolvedValueOnce(code)
      .mockResolvedValueOnce(Buffer.from("broken"));
    await expect(run()).rejects.toThrow(/Invalid screenshot/);
  });

  it("checks size before digest, and refuses mismatching bytes", async () => {
    const { deps, run } = fixture(true);
    deps.download.mockResolvedValueOnce(new Uint8Array(5 * 1024 * 1024 + 1));
    await expect(run()).rejects.toThrow(/oversized/);
    deps.download.mockResolvedValueOnce(Buffer.from("changed"));
    await expect(run()).rejects.toThrow(/integrity mismatch/);
  });
});

describe("registry download", () => {
  it.each([
    "https://127.0.0.1/site",
    "https://[::1]/",
    "https://user:password@example.com/site",
    "http://example.com",
    "https://example.com:8888",
  ])("rejects %s before DNS", async (url) => {
    await expect(downloadAsset(url, 12)).rejects.toThrow(/HTTPS/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects mixed answers and pins a validated address for TLS", async () => {
    const publicAddress = { address: "93.184.216.34", family: 4 };
    lookup.mockResolvedValueOnce([
      publicAddress,
      { address: "169.254.169.254", family: 4 },
    ]);
    await expect(downloadAsset(source, 12)).rejects.toThrow(/public addresses/);
    expect(get).not.toHaveBeenCalled();
    lookup.mockResolvedValue([publicAddress]);
    function respond(statusCode: number) {
      get.mockImplementationOnce((_options, callback) => {
        const response = Object.assign(
          Readable.from([Buffer.from("1234"), Buffer.from("5678")]),
          { statusCode, headers: {} }
        );
        callback(response);
        return new EventEmitter();
      });
    }
    respond(302);
    await expect(downloadAsset(source, 12)).rejects.toThrow(/redirect/);
    expect(get).toHaveBeenCalledTimes(1);
    respond(200);
    await expect(downloadAsset(source, 6)).rejects.toThrow(/size limit/);
    respond(200);
    expect(await downloadAsset(source, 8)).toEqual(Buffer.from("12345678"));
    expect(get.mock.calls.at(-1)?.[0]).toMatchObject({
      hostname: publicAddress.address,
      servername: "example.com",
      headers: { Host: "example.com" },
      agent: false,
    });
  });
});
