# Extension review service

The service runs separately from the multi-branch web host. One Node 24 process owns a private SQLite database. It authenticates publishers and reviewers through CasualOS, journals decisions and projects approved snapshots into the public registry. The web client reads discovery metadata from CasualOS and approved bytes from this service.

## Deployment

Run `node --import tsx server/registry/start.ts` from the repository root after `pnpm install --frozen-lockfile`. Route a dedicated HTTPS origin through a reverse proxy to `127.0.0.1:8788` (override with `PORT`). Allow time for ingestion, limit request rates, and exclude authorization headers, query strings and private responses from logs and caches.

| Setting                          | Purpose                                                                                                                                                           |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXTENSION_REGISTRY_RECORD_NAME` | Public catalog record name, shared with the web build. Use a new record with a dedicated writer account.                                                          |
| `REGISTRY_PUBLIC_ORIGIN`         | Public HTTPS origin of this service, shared with the web build. Keep it stable for installed releases.                                                            |
| `REGISTRY_DATABASE`              | Absolute path on persistent local storage outside the web root. Provision a private directory and back up the journal and assets together.                        |
| `REGISTRY_WRITER_SESSION`        | Server-only CasualOS session authorized to write the public record. Rotate before expiry.                                                                         |
| `REGISTRY_REVIEWER_RECORD`       | Separate role record. Grant reviewers the admin role here. Keep public record write access exclusive to the service.                                              |
| `REGISTRY_RECORD_LIMIT_BYTES`    | Positive maximum serialized item size at or below the catalog subscription limit.                                                                                 |
| `REGISTRY_CHALLENGE_SECRET`      | Server-only random secret for source challenges. Generate with `openssl rand -hex 32`. Rotation requires replacing proofs.                                        |
| `REGISTRY_FILE_ORIGINS`          | Comma-separated trusted HTTPS origins serving CasualOS files under the publisher ID. Include all shared upload hosts to exclude them from independent challenges. |
| `REGISTRY_BUILTINS`              | Comma-separated allowlist of shipped extension IDs eligible for editorial placement.                                                                              |
| `SEED_BIBLE_ENDPOINT`            | CasualOS HTTPS origin. Defaults to `https://auth.seedbible.org`.                                                                                                  |

Set both public values in GitHub Actions repository variables for the web build. Keep secrets confined to the service. See the [publisher and reviewer commands](../../packages/seed-bible-extension-scripts/README.md).

## Review and recovery

Publishers submit a declared extension ID and set URL. The service checks ownership and snapshots the normalized manifest, SRI-checked bundle and validated images. Each publisher gets ten submission attempts per hour, with five pending releases per listing. A repeated snapshot returns its existing status. Reviewers can inspect code as text, compare permissions, add private notes and return feedback.

A decision reserves the current listing revision in SQLite. Approval changes the submission status to `publishing` while the service writes the reviewed snapshot and updates the public listing. The service releases the archived files and records the approval together after confirming the listing write. A first approval that fails before the listing changes leaves those files private. A previously approved release remains available to existing installations.

Keep the database and public catalog paired, with a single service instance and no out-of-band catalog writes. If publication fails, correct the service issue and retry the reserved decision in the queue. The service checks uncertain writes on startup and once a minute. If the listing already reflects the reserved decision, it completes the local approval. Otherwise it restores the last committed listing or removes a stale listing after unlisting. CasualOS writes can arrive late, so readers may briefly see stale metadata or an unavailable download until the next successful check. Only identities with interrupted writes need these ongoing checks.

Keep the archive available after unlisting. To pause changes, block POST requests at the proxy while continuing to serve `/assets/` and `/bundles/`. Disable discovery by removing the public record from the web build. Preserve stored release references and backups.

## Verification

Run the local controller checks and the two-release pilot without live credentials.

```sh
bun script/check-extension-registry.mjs
pnpm --filter ./packages/seed-bible-extension-scripts build
node --import tsx script/pilot-extension-registry.mjs
```

The pilot exercises the compiled CLI and service with in-memory CasualOS controllers and simulated file delivery. Before enabling public submissions, repeat the [staging checklist](../../openspec/changes/extension-store-registry/design.md#backend-boundary) with separate identities on disposable records. Check the actual file URL layout, record size limits, role revocation, pagination, public archive access and conditional decision recovery.
