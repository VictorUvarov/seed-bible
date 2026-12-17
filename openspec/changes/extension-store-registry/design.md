## Context

The publisher uploads a bundle and overwrites a stable extension-set URL on each release. ExtensionManager can discover a set without installing it and remembers source URLs across devices. That behavior makes a mutable publisher URL unsuitable as the authority for an approved release. ExtensionReviewsManager currently identifies reviews by sourced ID. The storefront prototype selects featured built-ins in code.

## Goals / Non-Goals

**Goals**

Keep public reads available to signed-out readers. Allow every authenticated publisher to submit. Make the approved manifest and executable bytes reproducible across installation, restart and device sync. Keep submission data private.

**Non-Goals**

Payments, ratings, automatic approval, generalized CasualOS marketplace APIs and emergency remote disablement are outside this release. A direct developer link remains an independent installation path.

## Decisions

### Separate public discovery from private decisions

Use a Seed Bible-managed CasualOS record with public, admin-controlled listing data and a separate private area for submissions and audit history. Read public pages by marker through the existing records client. A single shared public document would force unrelated edits to overwrite each other.

Route submissions and decisions through a trusted Seed Bible server handler. Authenticate the caller with CasualOS, derive publisher identity from the session, check source control and recheck reviewer privileges on every decision. Keep privileged credentials on the server. Authors can read their own status and feedback through the handler. Reviewers can read the queue and internal notes. Public listing data never includes those fields. Limit submission size and frequency per publisher.

First verify anonymous pagination, restricted writes, publisher identity, admin checks and competing decisions against a test record. Use serialized or conditional writes per listing, with a durable decision ID for retries. If Records cannot enforce a required invariant, isolate that operation in Seed Bible's server storage and document the gap before proposing a CasualOS change. Client-only role checks cannot enforce these boundaries.

### Identify the publisher and freeze the release

Use the existing sourced extension ID for hosted entries and the bundled ID for built-ins. Bind each hosted listing to its verified publisher. For CasualOS uploads, check the publishing record and artifact provenance. For independent hosts, require a publisher-specific challenge at the source before accepting the first submission. Validate HTTPS destinations, redirects, response sizes and media before server retrieval. Never execute submitted code during ingestion.

| Object     | Fields and authority                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Submission | ID, publisher, sourced ID, source URL, version, manifest digest, bundle integrity, proposed category, state and timestamps              |
| Release    | Immutable validated manifest, resolved asset references, original source identity, exact bundle hash and version                        |
| Listing    | Stable ID, publisher, approved release reference or bundled ID, category, visibility, optional feature rank, localized copy and artwork |
| Decision   | Submission ID, previous revision, reviewer, action, time, author feedback and separate internal notes                                   |

Capture the exact manifest, including permissions, network access and media, at submission. Require bundle integrity and retain immutable release assets. Preserve source identity when storing snapshots so moving an artifact cannot change its publisher or consent scope. Identical retries return the same submission. A changed release needs a new submission. Reject stale decisions against an already decided submission or changed listing revision.

### Promote releases explicitly

Reviewers approve the snapshot they inspected. Write the immutable release first, then switch the public listing reference as one decision. Recover interrupted writes by decision ID. A failed promotion leaves the prior release intact. Rejecting a candidate records feedback without changing the live release.

Store installations persist a registry reference and last approved release identity across devices. Resolve updates through that reference on startup and reconciliation. Never fall back to the publisher's mutable URL for a store install. Check integrity before execution and reuse sandbox consent for permission changes. Preserve the previous working release if an update fails or consent is declined.

Keep legacy direct installs on their existing source path and label them accordingly. A matching store listing offers an explicit switch to the approved release. A direct install cannot silently replace a store-managed release. Show a hosted verification mark only for a matching reviewed release. Existing ID-only reviews need explicit confirmation before being applied to a hosted store release. Built-in verification remains unchanged.

### Keep browsing independent of installation

Fetch a paginated index of approved metadata on store open, merge with bundled and installed entries by identity, and filter locally. Avoid fetching every publisher manifest during browsing. Apply customization visibility before selecting featured items or computing counts. Store-owned editorial metadata can feature built-ins without importing code from a remote source.

Cache the last complete validated index per registry. Replace it after a successful refresh, including an empty result. On failure, label cached content and allow retry. Require fresh listing confirmation for new hosted installs. An unlisted extension leaves discovery while existing users retain management and the last approved release. Unlisting alone does not revoke installed code.

## Risks / Trade-offs

- A stale cache can show withdrawn picks. Refresh before installation and remove them on the next successful sync.
- Public submission invites spam. Require an authenticated publisher, deduplicate attempts and enforce quotas before retrieving assets.
- Two installation paths can confuse readers. Show provenance and distinguish a direct version from the reviewed version.
- The prototype substitutes category symbols for missing icons. Preserve the specified initials fallback and use category symbols in navigation.

## Migration Plan

1. Provision a test record, validate the permission matrix and deploy registry reads behind configuration. Existing builds continue to use bundled and saved sources.
2. Enable submission and review for a pilot release. Exercise approval, update, rejection, unlisting and recovery before enabling general submissions.
3. Enable the storefront and remove manual link entry together. Update publisher output and documentation. Keep old direct links working.
4. To roll back, pause submissions and promotions, disable remote discovery and retain approved snapshots and installed references. Never redirect pinned installations to mutable sources.

Bible Atlas can join independently through draft PR #1796. Confirm whether to keep its existing auto-install setting separately from selecting it as a featured pick.

## Task 1.1 - CasualOS test record results

Run `bun script/check-extension-registry.mjs` from the repository root. The probe uses the installed `@casual-simulation/aux-records` 4.2.8-alpha.38630400059 controllers with MemoryStore, an owner, a delegated admin, an unrelated publisher and anonymous access. All identities, roles and records exist only for the process lifetime. These results cover controller behavior. HTTP routing, production storage, quotas and deployed configuration still need a staging check.

| Check                | Observed result                                                                                                                                                       | Registry decision                                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public discovery     | All three reader roles saw only a, b, c under `publicRead:extensions`. Explicit ascending order and a cursor of b yielded c. A cursor of c returned no items.         | Use an exclusive address cursor. MemoryStore has no page cap. Verify ordering and actual page boundaries over HTTP.                                                                                               |
| Private submissions  | Anonymous readers and the publisher could neither read nor list the private queue. The admin could do both.                                                           | Keep internal notes private. Return author-specific feedback through a trusted handler.                                                                                                                           |
| Writes               | Anonymous and publisher attempts to create or replace public listings or overwrite private data were denied. Admin writes succeeded.                                  | Keep registry write credentials separate from publishing keys.                                                                                                                                                    |
| Admin checks         | Only the delegated admin among the three readers could list permissions. Revocation denied the next permission check, private read and decision write.                | Recheck privileges for every decision. A UI role indicator alone is insufficient.                                                                                                                                 |
| Attribution          | The publisher's subjectless key produced a manifest and file with the publisher ID and a null subject ID. The authenticated file read response exposed neither field. | Verify publisher control through authenticated identity and trusted manifest provenance. Validate referenced bytes independently. A storage path cannot establish who uploaded them.                              |
| Public files         | Anonymous file read signing returned `not_logged_in` despite the public marker. Signed-in reading succeeded. The probe simulates upload completion.                   | Verify direct public asset delivery separately. Signed URL generation and direct HTTP access are different operations.                                                                                            |
| Concurrent decisions | An owner and an admin wrote opposite decisions to the same pending address. Both calls succeeded and one value remained.                                              | Make the Seed Bible server the single decision authority. Use a durable conditional transition on pending revision with an idempotency key. Publish only the winning decision and retry failed projection writes. |

### Backend boundary

The local results support existing CasualOS Records for public listings and protected data. Plain record writes cannot guarantee a single winning decision. Use transactional Seed Bible storage for decisions unless the deployed service demonstrates equivalent conditional writes. No CasualOS patch is currently required by this approach. Revisit that assessment if the deployed API cannot provide trustworthy ownership evidence or enforce the required access rules.

Before enabling submissions, repeat the matrix on a disposable staging record using separate sessions. Insert enough listings to force multiple server pages, check anonymous asset URLs, confirm the public manifest response carries trusted publisher metadata, revoke the reviewer role and race decisions through the server handler. Require exactly one successful transition and no disclosure of private data. Record any differences before rollout.

## PR 1 integration contract

Set the build variable `EXTENSION_REGISTRY_RECORD_NAME` to the **public record name**. The browser receives this value, so never supply a record key. An absent value disables registry reads. Server rendering and native builds skip hosted registry installs. Existing native restrictions continue to apply.

The publisher and moderation work must produce the following data for the web client.

| Record address         | Marker                          | Contents                                                                                                                                                                      |
| ---------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listing/<sha256(id)>` | `publicRead:extensions`         | One schema v1 listing per full ID, including editorial metadata. A built-in listing only decorates an extension shipped in this build.                                        |
| `release/<releaseId>`  | `publicRead:extension-releases` | The immutable hosted extension snapshot. The release ID is the SHA-256 hex digest of the stable JSON serialization of schema version, sourced ID, publisher ID and extension. |

Use the address helpers in `extensionRegistry.ts` and the validators and digest helper in `extensionRegistrySchema.ts`. Resolve URLs and source the ID before hashing. Keep the original source directory stable for bundle URLs and retain immutable files. During unlisting, remove the listing and retain previously approved snapshots for existing installations. Never write pending submissions or reviewer notes to either public marker.

The Extensions pane requests a refresh when opened. The storefront can read `extensions.registry.status` and `extensions.getRegistryCatalog()`, restrict browsing to discoverable entries, and keep installed entries available for management. Pass the displayed release ID to `extensions.installRegistryExtension(id, releaseId)` to confirm the same version. The existing direct-link UI remains independent until PR 3.

Store installations use a tagged non-URL value in the existing per-ID extension sources map. It records the registry name, publisher and last successful release digest. A disabled or different registry leaves that reference intact. Only a matching registry can restore it. Offline catalog caching covers display metadata. Starting a saved release still requires access to its snapshot and bundle.

## PR 2 submission and moderation service

The [deployment guide](../../../server/registry/README.md) covers the private SQLite journal, separate reviewer role record, CLI access and recovery. Web builds that enable the registry now also require `REGISTRY_PUBLIC_ORIGIN`. The reader fetches the bundle from `/bundles/<releaseId>` and verifies its integrity while retaining the publisher URL as the source for identity and consent. Reviewed images use content-addressed archive URLs. Release-specific verification remains a separate decision in the existing reviews record.

The local two-release pilot used the compiled publisher CLI and CasualOS test controllers. Anonymous discovery returned no entries before approval, version one during review, rejection and correction, version two after promotion and no entries after unlisting. The author received feedback without private notes. Deployment-specific staging checks remain open under task 2.8.
