## 1. PR 1 - Registry and release loading

- [x] 1.1 Exercise a test CasualOS record with anonymous, publisher and admin identities. Record results for pagination, private reads, denied writes, uploader identity, admin checks and conflicting decisions. Identify any operation requiring Seed Bible server storage or a CasualOS follow-up. See the local test record results in design.md.
- [x] 1.2 Define versioned listing, release and editorial schemas. Test invalid records, unknown schema versions and duplicate declared IDs across sources.
- [x] 1.3 Add configurable public registry reads and a complete-index cache. Test multiple pages, partial failure, successful empty refresh, disabled configuration and offline startup.
- [x] 1.4 Merge bundled, installed and approved identities. Verify hidden entries cannot appear in discovery and unlisted installs remain removable.
- [x] 1.5 Resolve immutable approved manifests and verify bundle integrity. Test changed publisher URLs, mismatched bytes and blocked new installs with stale data.
- [x] 1.6 Persist store provenance and release references through local storage and profile sync. Test restart, second-device restore, direct-install coexistence and rollback without mutable fallback.
- [x] 1.7 Reuse sandbox consent for approved updates. Verify declined permissions and failed downloads retain the working version.

## 2. PR 2 - Public submissions and admin moderation

- [ ] 2.1 Add authenticated submission and status operations with quotas and private storage. Test anonymous denial, cross-publisher isolation and author access to feedback.
- [ ] 2.2 Verify publisher control for CasualOS and independently hosted sources. Test successful claims, failed challenges and attempts to replace another publisher's listing.
- [ ] 2.3 Validate and snapshot releases without execution. Test unsafe redirects, size limits, invalid media, missing integrity, changed manifests and duplicate retries.
- [ ] 2.4 Add publisher CLI submission and status commands. Demonstrate publish, submit, rejection feedback and corrected resubmission against a test record.
- [ ] 2.5 Build the admin review queue with release details, permission changes and private notes. Verify a reviewer can compare two versions and a publisher cannot read internal notes.
- [ ] 2.6 Implement approval, rejection and unlisting with server-side authorization and decision history. Test revoked admin access, simultaneous decisions, failed promotion and retry.
- [ ] 2.7 Add category, feature ordering, artwork and localized copy controls. Verify that featuring grants neither verification nor installation and a new release cannot inherit a hosted badge.
- [ ] 2.8 Repeat the design.md permission and pagination checks on staging and run a two-release pilot. Confirm a signed-out reader sees only the approved release throughout submission, rejection, resubmission, promotion and unlisting.

## 3. PR 3 - Desktop and mobile storefront

- [ ] 3.1 Replace prototype selections with registry metadata and bundled defaults. Test featured ordering, hidden picks, missing artwork and the specified initials fallback.
- [ ] 3.2 Connect search, categories, installation filters, counts and reset. Verify localized matching, empty results and retained selections after returning from details.
- [ ] 3.3 Connect details, verification, media, consent and explicit direct-to-store switching. Test that browsing runs no extension code and direct links cannot replace a store install silently.
- [ ] 3.4 Provide loading, cached, offline and retry states. Test cold and warm starts with the registry unavailable.
- [ ] 3.5 Remove manual link entry from both interfaces and update CLI output, generated hosting pages and developer documentation. Verify no instructions reference the removed control and direct developer links still offer consent.
- [ ] 3.6 Check keyboard navigation, screen-reader announcements, touch interaction, RTL and theme support. Capture desktop and mobile screenshots of discovery, filtered results and details.
- [ ] 3.7 Document launch and rollback settings. Rehearse disabling discovery and writes while preserving management of existing store installations.

## 4. Separate Bible Atlas integration

- [ ] 4.1 Reconcile draft PR #1796 with the current extension API. Verify its manifest and tests and record the auto-install decision independently of featuring.
- [ ] 4.2 Add Atlas icon, screenshots, localized listing copy and promotional artwork. Verify asset validation and preview the listing on desktop and mobile.
- [ ] 4.3 Feature Atlas once available. Verify it opens the correct details, appears under Visual guides and can be removed from featured placement without changing installation state.
