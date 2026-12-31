# daily-release Delta Spec

## ADDED Requirements

### Requirement: Release channel formats

New published setup versions SHALL use exactly one of `X.Y.Z-alpha.N`, `X.Y.Z-rc.N`, or `X.Y.Z`, with positive integer `N` and one shared version across all packages. New releases MUST NOT use legacy prerelease spellings such as `-rc141`; existing legacy tags and versions remain readable history only.

#### Scenario: Strict alpha format

- **WHEN** a new alpha version is prepared
- **THEN** it MUST match `X.Y.Z-alpha.N` with a positive integer `N`, for example `11.1.0-alpha.1`

#### Scenario: Strict RC format

- **WHEN** a new RC version is prepared
- **THEN** it MUST match `X.Y.Z-rc.N` with a positive integer `N`, for example `11.1.0-rc.1`

#### Scenario: Legacy prerelease is history only

- **WHEN** the current or an earlier tag uses a legacy spelling such as `11.0.0-rc141`
- **THEN** it remains readable history and MUST NOT be used for a new publication

### Requirement: Agent alpha and RC release authority

The agent SHALL be permitted to publish alpha and RC releases without owner approval. An alpha release serves live testing of unfinished work on one or more PCs. An RC release SHALL require at least one completed change, all changes included in `main` finalized, and no active live alpha test of the released content.

#### Scenario: Alpha test release

- **WHEN** the agent needs a published build to test unfinished work on one or more PCs
- **THEN** the agent MAY publish an `X.Y.Z-alpha.N` release without owner approval

#### Scenario: RC after finalized main

- **WHEN** at least one change is complete, all changes included in `main` are finalized, and no live alpha test is active
- **THEN** the agent MAY publish an `X.Y.Z-rc.N` release without owner approval

#### Scenario: RC defect returns to alpha

- **WHEN** live testing finds a defect in an issued RC
- **THEN** the next publication uses a higher `alpha.N` before a later `rc.N`, and code MUST NOT change under the already issued RC

### Requirement: Owner-requested stable release

A stable `X.Y.Z` release SHALL be published only on an explicit owner request that names the stable version and its source RC. The stable release SHALL preserve the verified product content of that RC and change only version, internal dependency references, lockfile, generated outputs and release metadata.

#### Scenario: Stable without owner request

- **WHEN** no explicit owner request naming the stable version and source RC exists
- **THEN** the agent MUST NOT publish the stable release

#### Scenario: Stable from the named RC

- **WHEN** the owner requests stable `X.Y.Z` from a published `X.Y.Z-rc.N`
- **THEN** the stable release preserves that RC's product content and is based on the named RC

#### Scenario: No unrelated dependency update

- **WHEN** a stable release promotes its source RC
- **THEN** unrelated dependency updates, including automatic DSH pin updates, MUST NOT be included

### Requirement: Channel-specific release gates

Alpha releases SHALL run the static release gate, skip affected-module Vitest, and MAY publish with a blocked Hindsight acceptance report. RC and stable releases SHALL run the full affected-module gate and require a passing Hindsight acceptance report.

#### Scenario: Alpha with blocked acceptance

- **WHEN** an alpha release is prepared while the Hindsight acceptance report is blocked
- **THEN** the release gate MUST allow publication without an owner-requested trailer

#### Scenario: RC requires full verification

- **WHEN** an RC release is prepared with skipped affected-module Vitest or a blocked Hindsight acceptance report
- **THEN** the release gate MUST refuse publication

#### Scenario: Stable requires full verification

- **WHEN** a stable release is prepared with skipped affected-module Vitest or a blocked Hindsight acceptance report
- **THEN** the release gate MUST refuse publication

### Requirement: Prerelease publication status

Alpha and RC releases SHALL be published as prereleases and MUST NOT be marked latest. Stable releases SHALL be published as normal releases eligible to be latest.

#### Scenario: Alpha or RC GitHub Release

- **WHEN** the release workflow creates a GitHub Release for an alpha or RC version
- **THEN** the Release MUST be marked prerelease and MUST NOT be marked latest

#### Scenario: Stable GitHub Release

- **WHEN** the release workflow creates a GitHub Release for a stable version
- **THEN** the Release is a normal release eligible to be latest

## MODIFIED Requirements

### Requirement: CI-owned issue closure

The existing CI `close-issues` job SHALL own automated issue closure only after a stable `X.Y.Z` publication and confirmation of its GitHub Release. Alpha and RC releases MUST NOT close issues, post closeout comments, or record closeout completion. It SHALL close eligible open issues as completed, preserve comment-marker idempotency, skip closed, `wontfix`, and `invalid` issues, and verify its own outcome.

#### Scenario: Successful release closeout

- **WHEN** a stable release is published with eligible open issues
- **THEN** CI posts the release reference once per eligible issue and closes each as completed

#### Scenario: Prerelease does not close issues

- **WHEN** an alpha or RC release is published with eligible open issues
- **THEN** CI closes no issue, posts no closeout comment, and records no completed closeout for it

#### Scenario: Publication fails

- **WHEN** publication fails or the expected GitHub Release is absent
- **THEN** automated issue closure does not run

#### Scenario: Closeout resumes after commenting

- **WHEN** an interrupted closeout has already posted its marked comment on an otherwise eligible open issue
- **THEN** the resumed closeout completes the outstanding closure without posting another comment

#### Scenario: An issue is excluded before closeout

- **WHEN** an issue is already closed or carries `wontfix` or `invalid` at closeout time
- **THEN** CI skips that issue without reopening or commenting on it
