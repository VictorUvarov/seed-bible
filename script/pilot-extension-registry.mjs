// Run with node --import tsx after building seed-bible-extension-scripts.
// All records, identities and files are local. The compiled CLI talks HTTP
// to the real registry service, backed by the CasualOS test controllers.
import { Buffer } from "node:buffer";
import process from "node:process";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { registryServer } from "../server/registry/service.ts";
import {
  registryListingAddress,
  registryReleaseAddress,
  LISTING_MARKER,
  RELEASE_MARKER,
} from "../packages/seed-bible/seed-bible/managers/extensionRegistry.ts";

const require = createRequire(import.meta.url);
const {
  createTestControllers,
  createTestUser,
  createTestRecordKey,
} = require("@casual-simulation/aux-records/TestUtils.js");
const {
  DataRecordsController,
} = require("@casual-simulation/aux-records/DataRecordsController.js");
const services = createTestControllers();
const { store, policies, auth } = services;
const records = new DataRecordsController({
  store,
  policies,
  metrics: store,
  config: store,
  recordsStore: store,
});
const author = await createTestUser(services, "publisher@example.com");
const admin = await createTestUser(services, "admin@example.com");
const { recordName } = await createTestRecordKey(
  services,
  admin.userId,
  "catalog"
);
const publisher = await createTestRecordKey(
  services,
  author.userId,
  author.userId,
  "subjectless"
);
const id = "guide";
const address = "extension-sets/" + id;
const recordsOrigin = "https://auth.example.org";
const source =
  recordsOrigin +
  "/api/v2/records/data?" +
  new URLSearchParams({ recordName: author.userId, address });
const file = recordsOrigin + "/" + author.userId + "/guide.js";
let bytes;
function ok(result) {
  assert.equal(result.success, true, result.errorCode);
  return result;
}
async function publish(version, code) {
  bytes = Buffer.from(code);
  const integrity =
    "sha384-" + createHash("sha384").update(bytes).digest("base64");
  const meta = {
    id,
    version,
    integrity,
    translations: { en: { title: "Study guide", description: "Notes" } },
  };
  ok(
    await records.recordData(
      publisher.recordKey,
      address,
      { id, extensions: [{ url: file, meta }] },
      null,
      true,
      true,
      ["publicRead"]
    )
  );
}
async function write(key, value, marker) {
  ok(
    await records.recordData(recordName, key, value, admin.userId, true, true, [
      marker,
    ])
  );
}
const server = registryServer({
  path: ":memory:",
  secret: randomUUID(),
  recordsOrigin,
  origin: "https://archive.example.org",
  builtins: [],
  async identify(sessionKey) {
    const session = ok(await auth.validateSessionKey(sessionKey));
    return {
      user: session.userId,
      admin: async () => session.userId === admin.userId,
    };
  },
  async readData(name, key) {
    return ok(await records.getData(name, key, null));
  },
  async download(url) {
    assert.equal(url, file);
    return bytes;
  },
  projection: {
    async readListing(key) {
      const result = await records.getData(
        recordName,
        registryListingAddress(key),
        null
      );
      if (result.errorCode === "data_not_found") return;
      return ok(result).data;
    },
    snapshot: (release) =>
      write(registryReleaseAddress(release.releaseId), release, RELEASE_MARKER),
    async listing(key, listing) {
      if (listing)
        await write(registryListingAddress(key), listing, LISTING_MARKER);
      else
        ok(
          await records.eraseData(
            recordName,
            registryListingAddress(key),
            admin.userId
          )
        );
    },
  },
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
async function cli(...args) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["packages/seed-bible-extension-scripts/dist/cli.js", ...args],
    {
      env: {
        ...process.env,
        SEED_BIBLE_SESSION_KEY: author.sessionKey,
        SEED_BIBLE_REGISTRY_URL: origin,
      },
    }
  );
  return JSON.parse(stdout);
}
async function decide(submissionId, revision, action) {
  const response = await fetch(origin + "/api/registry/decision", {
    method: "POST",
    headers: {
      authorization: "Bearer " + admin.sessionKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      submissionId,
      decisionId: randomUUID(),
      revision,
      action,
      notes: "private note",
      ...(action === "reject" && { feedback: "Fix the manifest" }),
    }),
  });
  assert.equal(response.status, 200, await response.text());
}
async function anonymous(...versions) {
  const { items } = ok(
    await records.listDataByMarker({
      recordKeyOrName: recordName,
      userId: null,
      marker: LISTING_MARKER,
      startingAddress: null,
      sort: "ascending",
    })
  );
  assert.deepEqual(
    items.map((i) => i.data.version),
    versions
  );
  assert.doesNotMatch(JSON.stringify(items), /private note|Fix the manifest/);
}
try {
  const submit = () => cli("submit", source, "--id", id, "--category", "study");
  await publish("1", "first");
  const initial = await submit();
  await anonymous();
  await decide(initial.id, 0, "approve");
  await anonymous("1");
  await publish("2", "candidate");
  const candidate = await submit();
  await anonymous("1");
  await decide(candidate.id, 1, "reject");
  const status = await cli("status", candidate.id);
  assert.equal(status.items[0].feedback, "Fix the manifest");
  assert.doesNotMatch(JSON.stringify(status), /private note/);
  await anonymous("1");
  await publish("2", "corrected");
  const corrected = await submit();
  assert.notEqual(corrected.id, candidate.id);
  await anonymous("1");
  await decide(corrected.id, 2, "approve");
  await anonymous("2");
  await decide(corrected.id, 3, "unlist");
  await anonymous();
  console.log(
    "PASS CLI submission, author feedback, correction, promotion and anonymous catalog through unlisting"
  );
} finally {
  server.close();
}
