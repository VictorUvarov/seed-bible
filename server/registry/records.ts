import type {
  RecordsClientInputs,
  RecordsClientOutputs,
} from "@casual-simulation/aux-records/RecordsClient.js";
import {
  LISTING_MARKER,
  RELEASE_MARKER,
  registryListingAddress,
  registryReleaseAddress,
} from "../../packages/seed-bible/seed-bible/managers/extensionRegistry";
import { parseRegistryListing } from "../../packages/seed-bible/seed-bible/managers/extensionRegistrySchema";
import { MANIFEST_LIMIT } from "./ingest";
import { RegistryError, type Projection } from "./store";

// Bound the decoded response even for chunked or compressed delivery.
// Ingestion separately checks the manifest without the Records envelope.
const MANIFEST_RESPONSE_LIMIT = MANIFEST_LIMIT + 16 * 1024;

async function readManifestResponse(response: Response) {
  if (!response.body) throw new RegistryError(502, "Missing Records response.");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MANIFEST_RESPONSE_LIMIT);
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > bytes.length) {
      await reader.cancel();
      throw new RegistryError(413, "Manifest exceeds its size limit.");
    }
    bytes.set(value, size);
    size += value.byteLength;
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))
  );
}

export function recordsAdapter(
  endpoint: string,
  record: string,
  reviewerRecord: string,
  session: string
) {
  // Match the CasualOS procedure transport while bounding the time spent
  // holding a listing reservation and refusing credential-bearing redirects.
  function client(key?: string) {
    return async <K extends keyof RecordsClientInputs>(
      procedure: K,
      input: RecordsClientInputs[K],
      parse: (response: Response) => Promise<RecordsClientOutputs[K]> = (
        response
      ) => response.json()
    ): Promise<RecordsClientOutputs[K]> => {
      const response = await fetch(endpoint + "/api/v3/callProcedure", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          "content-type": "application/json",
          origin: "https://auth.ao.bot",
          ...(key ? { authorization: "Bearer " + key } : {}),
        },
        body: JSON.stringify({ procedure, input }),
      });
      return parse(response);
    };
  }
  const writer = client(session);
  async function put(address: string, data: unknown, marker: string) {
    const result = await writer("recordData", {
      recordKey: record,
      address,
      data,
      markers: [marker],
    });
    if (!result.success)
      throw new RegistryError(
        502,
        "Records write failed. Retry the reserved decision."
      );
  }
  const projection: Projection = {
    snapshot: (release) =>
      put(registryReleaseAddress(release.releaseId), release, RELEASE_MARKER),
    async readListing(id) {
      const result = await writer("getData", {
        recordName: record,
        address: registryListingAddress(id),
      });
      if (result.success === false && result.errorCode === "data_not_found")
        return undefined;
      if (
        result.success &&
        result.recordName === record &&
        result.markers?.includes(LISTING_MARKER)
      ) {
        const listing = parseRegistryListing(result.data);
        if (listing?.id === id) return listing;
      }
      throw new RegistryError(502, "Could not confirm the published listing.");
    },
    async listing(id, listing) {
      const address = registryListingAddress(id);
      if (listing) return put(address, listing, LISTING_MARKER);
      const result = await writer("eraseData", { recordKey: record, address });
      if (!result.success && result.errorCode !== "data_not_found")
        throw new RegistryError(
          502,
          "Unlisting failed. Retry the reserved decision."
        );
    },
  };
  return {
    projection,
    async identify(token: string) {
      const api = client(token);
      const result = await api("listSessions", {});
      if (!result.success) return null;
      // No target user is supplied, so CasualOS lists the authenticated
      // caller's own sessions. The current one can be on a later page.
      const user = result.sessions[0]?.userId;
      if (!user) return null;
      return {
        user,
        async admin() {
          const roles = await api("listUserRoles", {
            recordName: reviewerRecord,
            userId: user,
          });
          return (
            roles.success &&
            roles.roles.some(
              (r) =>
                r.role === "admin" &&
                (r.expireTimeMs === null || r.expireTimeMs > Date.now())
            )
          );
        },
      };
    },
    async readData(recordName: string, address: string) {
      // Always read anonymously. The service writer's access must never
      // expose a private manifest through a public review.
      const result = await client()(
        "getData",
        { recordName, address },
        readManifestResponse
      );
      if (!result.success || result.recordName !== recordName)
        throw new RegistryError(
          400,
          "Publish the manifest publicly before submitting."
        );
      return { data: result.data as unknown, publisherId: result.publisherId };
    },
  };
}
