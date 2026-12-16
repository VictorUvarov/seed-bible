## Why

Readers currently need a link to discover independently published extensions. A public registry lets any developer submit a release for admin approval and lets readers discover approved releases alongside built-in tools.

## What Changes

- Give developers a submission path, review status, rejection feedback and a way to resubmit. Publishing alone leaves a release unlisted.
- Give administrators a private review queue, release approval, unlisting and editorial controls for categories and featured picks.
- Keep the last approved release available during update review. Keep listing approval, verification and featuring separate.
- Show featured picks above a searchable catalog with category and installation filters on desktop and mobile.
- **BREAKING** Remove manual link entry from the store and Settings. Preserve existing installations, developer testing and direct install links with consent.

## Capabilities

### New Capabilities

- `extension-registry` defines public listings, release identity, discovery and availability.
- `extension-submissions` covers publisher authorization, submission, status and resubmission.
- `extension-moderation` covers admin decisions, release promotion and curation.
- `extension-storefront` covers browsing, filtering, details and installation.

### Modified Capabilities

None. Preserve the existing icon and screenshot requirements, including the initials fallback.

## Impact

Seed Bible owns the registry client, publisher tooling, moderation UI, extension loading and storefront. Use existing CasualOS Records where possible and verify permissions against the deployed service before committing to a backend design. Plan three Seed Bible PRs and a separate Bible Atlas integration. The store can ship independently of Atlas.
