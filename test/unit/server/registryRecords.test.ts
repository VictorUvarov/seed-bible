// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { recordsAdapter } from "../../../server/registry/records";
import {
  LISTING_MARKER,
  registryListingAddress,
} from "../../../packages/seed-bible/seed-bible/managers/extensionRegistry";

const adapter = recordsAdapter(
  "https://auth.example.org",
  "catalog",
  "reviewers",
  "writer"
);
const listing = {
  schemaVersion: 1,
  kind: "builtin",
  id: "notes",
  editorial: { category: "study" },
};
const published = {
  success: true,
  recordName: "catalog",
  markers: [LISTING_MARKER],
  data: listing,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("cancels an oversized chunked manifest response before parsing", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"success":true,"data":"'));
      controller.enqueue(new Uint8Array(256 * 1024));
      controller.enqueue(new Uint8Array(32 * 1024));
      // More data is still in transit when the reader reaches the cap.
    },
    cancel,
  });
  vi.stubGlobal("fetch", async () => new Response(stream));
  await expect(adapter.readData("publisher", "manifest")).rejects.toMatchObject(
    { status: 413 }
  );
  expect(cancel).toHaveBeenCalledOnce();
});

it("allows a manifest at the limit plus the transport envelope", async () => {
  const data = { value: "x".repeat(256 * 1024 - '{"value":""}'.length) };
  vi.stubGlobal("fetch", async () =>
    Response.json({
      success: true,
      recordName: "publisher",
      publisherId: "publisher",
      data,
    })
  );
  expect(await adapter.readData("publisher", "manifest")).toEqual({
    publisherId: "publisher",
    data,
  });
});

it("reads the matching public listing with writer credentials", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json(published));
  vi.stubGlobal("fetch", send);
  expect(await adapter.projection.readListing("notes")).toEqual(listing);
  const request = send.mock.calls[0]![1]!;
  expect(new Headers(request.headers).get("authorization")).toBe(
    "Bearer writer"
  );
  expect(JSON.parse(String(request.body))).toEqual({
    procedure: "getData",
    input: { recordName: "catalog", address: registryListingAddress("notes") },
  });
});

it("treats only an explicit missing record as an absent listing", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ success: false, errorCode: "data_not_found" })
  );
  expect(await adapter.projection.readListing("notes")).toBeUndefined();
});

it.each([
  { success: false, errorCode: "not_authorized" },
  { ...published, recordName: "other" },
  { ...published, markers: ["private"] },
  { ...published, data: { ...listing, id: "other" } },
  { ...published, data: { ...listing, schemaVersion: 2 } },
])("fails a listing read on errors or inconsistent data", async (result) => {
  vi.stubGlobal("fetch", async () => Response.json(result));
  await expect(adapter.projection.readListing("notes")).rejects.toMatchObject({
    status: 502,
  });
});
