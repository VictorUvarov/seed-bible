import { recordsAdapter } from "./records";
import { registryServer } from "./service";

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing " + name);
  return value;
}
function origin(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin + "/" !== url.href)
    throw new Error("Expected a public HTTPS origin.");
  return url.origin;
}
const list = (name: string) =>
  process.env[name]
    ?.split(",")
    .map((x) => x.trim())
    .filter(Boolean) ?? [];
const recordsOrigin = origin(
  process.env.SEED_BIBLE_ENDPOINT || "https://auth.seedbible.org"
);
const record = required("EXTENSION_REGISTRY_RECORD_NAME");
const reviewers = required("REGISTRY_REVIEWER_RECORD");
if (record === reviewers) throw new Error("Use a separate reviewer record.");
const recordLimit = Number(required("REGISTRY_RECORD_LIMIT_BYTES"));
if (!Number.isSafeInteger(recordLimit) || recordLimit < 1)
  throw new Error("Invalid Records item limit.");
process.umask(0o077);
registryServer({
  recordsOrigin,
  recordLimit,
  fileOrigins: [recordsOrigin, ...list("REGISTRY_FILE_ORIGINS").map(origin)],
  origin: origin(required("REGISTRY_PUBLIC_ORIGIN")),
  path: required("REGISTRY_DATABASE"),
  secret: required("REGISTRY_CHALLENGE_SECRET"),
  builtins: list("REGISTRY_BUILTINS").filter((id) => !id.includes("#")),
  ...recordsAdapter(
    recordsOrigin,
    record,
    reviewers,
    required("REGISTRY_WRITER_SESSION")
  ),
}).listen(Number(process.env.PORT ?? 8788), "127.0.0.1");
