// Run with bun script/check-extension-registry.mjs. No network or credentials.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DataRecordsController } from "@casual-simulation/aux-records/DataRecordsController";
import {
  createTestControllers,
  createTestRecordKey,
  createTestUser,
} from "@casual-simulation/aux-records/TestUtils";

const services = createTestControllers();
const { store, policies, files } = services;
const data = new DataRecordsController({
  store,
  policies,
  metrics: store,
  config: store,
  recordsStore: store,
});
const { userId: owner } = await createTestUser(services, "owner@example.com");
const { userId: admin } = await createTestUser(services, "admin@example.com");
const { userId: publisher } = await createTestUser(
  services,
  "publisher@example.com"
);
const { recordName } = await createTestRecordKey(services, owner, "registry");
const marker = "publicRead:extensions";
function ok(result) {
  assert.equal(result.success, true, result.errorCode);
  return result;
}
function denied(result) {
  assert.equal(result.success, false);
  assert.ok(
    ["not_authorized", "not_logged_in"].includes(result.errorCode),
    result.errorCode
  );
}
ok(
  await store.assignSubjectRole(recordName, admin, "user", {
    role: "admin",
    expireTimeMs: null,
  })
);
const write = (id, address, value, tag = marker) =>
  data.recordData(recordName, address, value, id, true, true, [tag]);
const list = (userId, startingAddress = null, tag = marker) =>
  data.listDataByMarker({
    recordKeyOrName: recordName,
    userId,
    marker: tag,
    startingAddress,
    sort: "ascending",
  });

for (const address of ["c", "a", "b"])
  ok(await write(admin, address, { version: 1 }));
ok(await write(admin, "queue", { notes: "private" }, "private"));
for (const user of [null, publisher, admin]) {
  const page = ok(await list(user));
  assert.deepEqual(
    page.items.map((item) => item.address),
    ["a", "b", "c"]
  );
  assert.equal(page.totalCount, 3);
  assert.deepEqual(
    ok(await list(user, "b")).items.map((item) => item.address),
    ["c"]
  );
  assert.equal(ok(await list(user, "c")).items.length, 0);
  const checks = [
    await data.getData(recordName, "queue", user),
    await list(user, null, "private"),
    await policies.listPermissions(recordName, user),
  ];
  if (user === admin) checks.forEach(ok);
  else {
    checks.forEach(denied);
    denied(await write(user, "a", { version: 2 }));
    denied(await write(user, "new", { version: 1 }));
    denied(await write(user, "queue", { notes: "changed" }, "private"));
  }
}
assert.deepEqual(ok(await data.getData(recordName, "a", null)).data, {
  version: 1,
});
console.log(
  "PASS public marker, exclusive cursor, private reads, writes and admin checks"
);

// Match the CLI's subjectless publishing flow on a separate record.
const source = await createTestRecordKey(
  services,
  publisher,
  "publisher-record",
  "subjectless"
);
ok(
  await data.recordData(
    source.recordKey,
    "release",
    { version: 1 },
    null,
    true,
    true,
    ["publicRead"]
  )
);
const release = ok(await data.getData(source.recordName, "release", null));
const file = ok(
  await files.recordFile(source.recordKey, null, {
    fileSha256Hex: createHash("sha256").update("test").digest("hex"),
    fileByteLength: 4,
    fileMimeType: "text/plain",
    fileDescription: "test",
    headers: {},
    markers: ["publicRead"],
  })
);
ok(await files.markFileAsUploaded(source.recordName, file.fileName));
const stored = ok(await store.getFileRecord(source.recordName, file.fileName));
for (const item of [release, stored]) {
  assert.equal(item.publisherId, publisher);
  assert.equal(item.subjectId, null);
}
assert.equal(stored.uploaded, true);
const anonymousRead = await files.readFile(
  source.recordName,
  file.fileName,
  null
);
assert.equal(anonymousRead.errorCode, "not_logged_in");
const signedRead = ok(
  await files.readFile(source.recordName, file.fileName, admin)
);
assert.equal("subjectId" in signedRead, false);
assert.equal("publisherId" in signedRead, false);
console.log("PASS subjectless attribution and file read behavior");

// Both reviewers act on the same revision with ordinary recordData writes.
ok(await write(admin, "decision", { state: "pending" }, "private"));
const decisions = await Promise.all([
  write(admin, "decision", { state: "approved" }, "private"),
  write(owner, "decision", { state: "rejected" }, "private"),
]);
decisions.forEach(ok);
const outcome = ok(await data.getData(recordName, "decision", admin)).data;
assert.ok(["approved", "rejected"].includes(outcome.state));
console.log(
  "PASS reproduced two successful conflicting writes with one stored outcome"
);

ok(await store.revokeSubjectRole(recordName, admin, "user", "admin"));
denied(await policies.listPermissions(recordName, admin));
denied(await data.getData(recordName, "decision", admin));
denied(await write(admin, "decision", { state: "approved" }, "private"));
console.log("PASS revoked admin denied");
