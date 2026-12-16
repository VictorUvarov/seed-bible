## Purpose

Allow any developer to submit a published release for review and follow its progress without needing administrator access.

## ADDED Requirements

### Requirement: Public submission by publishers

Any authenticated developer SHALL be able to submit a release they control through the publisher tooling. Publishing alone MUST NOT add a release to the public catalog.

#### Scenario: First submission

- **WHEN** a new publisher submits a valid published release with proof of control
- **THEN** the publisher receives a submission ID and pending status, and the release stays out of public discovery

#### Scenario: Unauthenticated or unauthorized submission

- **WHEN** the caller is signed out or cannot prove control of the source or existing listing
- **THEN** the service rejects the request without changing a listing or creating a review item

### Requirement: Reproducible submission

The service SHALL capture the exact version, manifest, permission requests, publisher identity and bundle integrity for review. It SHALL validate the release without executing it and deduplicate retries.

#### Scenario: Invalid release

- **WHEN** a submitted release lacks a version, has invalid media metadata, uses an unsafe source or fails integrity validation
- **THEN** the publisher receives an actionable error and the release does not enter the queue

#### Scenario: Retry after a lost response

- **WHEN** a publisher repeats the same pending submission
- **THEN** the original submission ID and current status are returned without a duplicate review item

### Requirement: Private status and resubmission

Publishers SHALL be able to view their own submission history, decisions and author-facing feedback and submit a corrected release. Internal reviewer notes MUST remain private.

#### Scenario: Correct a rejected release

- **WHEN** the publisher reads a rejection reason and submits a corrected release
- **THEN** the new submission enters review with a new ID and the original decision remains in the history

#### Scenario: Another publisher requests status

- **WHEN** an unrelated publisher requests the submission by ID
- **THEN** the service denies access to the submission and its feedback
