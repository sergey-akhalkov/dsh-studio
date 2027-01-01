# daily-release Specification

## Purpose
Define daily release automation for published changes on the main branch, including version selection, guarded release initiation, GitHub Actions publication, completed issue attribution, and recovery.

## Requirements

### Requirement: CI validation of release notes

CI SHALL enforce the same structure, summary, and link rules before publication and recovery. CI SHALL derive the canonical archived-proposal issues from the shared `Release-Base..Release-Head` range and subtract the pinned `Release-Excluded-Issues` recorded at preparation.

#### Scenario: CI enforces the exact canonical issue links

- **WHEN** an automated release commit's tracked notes omit an eligible completed issue link or replace it with another same-repository or foreign issue link
- **THEN** CI refuses normal publication and recovery of that commit
- **AND** CI accepts notes linking exactly the archived-proposal issues of `Release-Base..Release-Head` minus the pinned exclusions

### Requirement: GitHub Actions release ownership

The existing release workflow SHALL remain the sole automated publisher of tags, Pages, and GitHub Releases. Automated publication SHALL verify the version-changing commit, prepared notes, and intended SHA. It SHALL consume the tracked notes file and preserve the existing manual release fallback.

#### Scenario: Publishing an automated release

- **WHEN** the automated release commit passes the CI gate
- **THEN** the workflow publishes the release on the intended commit using its tracked release notes

#### Scenario: A subsequent ordinary push arrives

- **WHEN** an ordinary push carries an automated release version whose publication is still pending
- **THEN** that push cannot publish the automated version on a different commit

#### Scenario: Automated notes are missing

- **WHEN** the automated release commit lacks its expected release notes file
- **THEN** the workflow refuses publication

#### Scenario: A manual release has no prepared notes

- **WHEN** a valid manual release uses the existing generated-notes path
- **THEN** the workflow preserves that publication behavior

### Requirement: CI-owned issue closure

The existing CI `close-issues` job SHALL own automated issue closure only after a stable `X.Y.Z` publication and confirmation of its GitHub Release, including a verified stable recovery dispatch. Alpha and RC releases MUST NOT close issues, post closeout comments, or record closeout completion. It SHALL close eligible open issues as completed, preserve comment-marker idempotency, skip closed, `wontfix`, and `invalid` issues, and verify its own outcome.

#### Scenario: Successful release closeout

- **WHEN** a stable release is published with eligible open issues
- **THEN** CI posts the release reference once per eligible issue and closes each as completed

#### Scenario: Prerelease does not close issues

- **WHEN** an alpha or RC release is published with eligible open issues
- **THEN** CI closes no issue, posts no closeout comment, and records no completed closeout for it

#### Scenario: Stable recovery retains closeout

- **WHEN** a verified stable recovery dispatch resumes `publish`, `release`, or `close-issues`
- **THEN** the gate exposes the stable channel and eligible issues are closed idempotently once

#### Scenario: Publication fails

- **WHEN** publication fails or the expected GitHub Release is absent
- **THEN** automated issue closure does not run

#### Scenario: Closeout resumes after commenting

- **WHEN** an interrupted closeout has already posted its marked comment on an otherwise eligible open issue
- **THEN** the resumed closeout completes the outstanding closure without posting another comment

#### Scenario: An issue is excluded before closeout

- **WHEN** an issue is already closed or carries `wontfix` or `invalid` at closeout time
- **THEN** CI skips that issue without reopening or commenting on it

### Requirement: Persisted closeout status

The release workflow SHALL persist the closeout outcome for the original release SHA as a GitHub
commit status with context `dsh-studio/closeout`, recording failure when the `close-issues` job
fails and success when it completes. CI SHALL read all pages of the status history for that
context: any recorded success SHALL make completion irreversible and keep a completed release
completed when an eligible issue is reopened, even if later failure statuses or skipped recoveries
follow.

#### Scenario: Persisted closeout success survives a vanished push run

- **WHEN** a failed original push run recorded a closeout failure boundary
- **AND** a later recovery completed closeout and recorded success
- **AND** an even later recovery or original-job rerun failed or skipped closeout and an eligible released issue was reopened
- **AND** the original failed push run is no longer listed
- **THEN** CI keeps the release completed
- **AND** it does not close or comment on the reopened issue again
- **AND** the next release is not blocked by the completed release

### Requirement: Closeout failure boundary ordering

Until a success status is recorded, the newest failed closeout status SHALL supply the boundary and
restrict accepted recovery evidence to runs strictly after it even when the original failed push
run is no longer listed.

#### Scenario: A recorded success is irreversible

- **WHEN** an older recovery completed closeout and recorded success
- **AND** a later rerun of the original closeout job or a later recovery failed or skipped closeout
- **AND** an eligible released issue is reopened
- **THEN** CI keeps the release completed
- **AND** it does not close or comment on the reopened issue again
- **AND** the next release is not blocked

### Requirement: Ambiguous recovery history

Without a visible original run or persisted status boundary, the newest verified recovery dispatch
decides. An older confirmed success followed only by skipped closeout SHALL be treated as ambiguous
and SHALL NOT re-close an already released or reopened issue, including an issue originally closed
without a closeout comment, while a genuinely interrupted closeout after its marked comment may
still close without a second comment.

#### Scenario: Ambiguous history does not re-close a reopened issue

- **WHEN** no push run or persisted status boundary is visible
- **AND** an older recovery confirmed closeout and a newer recovery skipped closeout
- **AND** an eligible released issue is open again with its release marker
- **THEN** closeout does not call issue close or post another comment

#### Scenario: Ambiguous history protects an originally closed unmarked issue

- **WHEN** an eligible issue was originally closed without a release comment and later reopened
- **AND** recovery history is ambiguous without a visible push run or persisted status boundary
- **THEN** closeout does not comment on or close that issue

#### Scenario: Interrupted closeout finishes after its comment

- **WHEN** closeout posted its marked comment and stopped before closing an eligible issue
- **AND** no confirmed older recovery success makes the history ambiguous
- **THEN** resumed closeout closes the issue without posting a second comment

#### Scenario: A persisted failure boundary rejects stale recovery success

- **WHEN** a failed original push run recorded a closeout failure boundary
- **AND** an older recovery success predates that boundary
- **AND** a recovery after the boundary skipped closeout
- **AND** the original failed push run is no longer listed
- **THEN** CI does not treat the older recovery success as completion
- **AND** a genuinely interrupted closeout can still finish after its marked comment without posting a second comment

### Requirement: CI issue attribution from archived proposals

CI closeout SHALL collect completed issues from archived proposals using standalone `Fixes`
directives in the release window, ignore `Refs` and incidental mentions, and exclude `wontfix` and
`invalid` issues from eligible completion.

#### Scenario: Extracting completed issues

- **WHEN** archived proposals contain repeated completion directives, reference directives, and incidental issue mentions
- **THEN** each eligible completed issue appears once
- **AND** reference-only issues are excluded

#### Scenario: Changes have no associated issues

- **WHEN** eligible changes have no associated issues
- **THEN** the changes remain eligible for release
- **AND** the completed issue set may be empty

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

The agent SHALL be permitted to publish alpha and RC releases without owner approval. Alpha is an optional agent-internal test build, published only when a deployed build is needed to test unfinished work; the owner is not expected to install or test it. RC is the agent's final delivery release after a completed change, all `main` changes finalized, and the agent's own verification and testing; this verified RC ends the agent's work. Alpha is not required before RC.

#### Scenario: Optional alpha test release

- **WHEN** the agent needs a published build to test unfinished work on one or more PCs
- **THEN** the agent MAY publish an `X.Y.Z-alpha.N` release without owner approval
- **AND** when no deployed test build is needed, the agent MAY proceed to the RC without publishing an alpha

#### Scenario: RC after finalized main and self-verification

- **WHEN** at least one change is complete, all changes included in `main` are finalized, and the agent has verified and tested the released content itself with no live alpha test active
- **THEN** the agent MAY publish an `X.Y.Z-rc.N` release without owner approval
- **AND** the agent's delivery work ends at this verified RC release

#### Scenario: RC defect returns to the next candidate

- **WHEN** testing finds a defect in an issued RC
- **THEN** code MUST NOT change under the already issued RC, and the next publication uses the next unused same-base RC, optionally preceded by a higher `alpha.N` when a live test build is needed

### Requirement: Release channel transitions

Each new publication SHALL follow one active release train: stable to a higher-base alpha.1 or rc.1; alpha.N to alpha.N+1 or the next unused same-base RC; RC to stable on owner request, the next unused same-base alpha, or the next unused same-base RC after a defect. No other transition is allowed, except the legacy migration path.

#### Scenario: Stable to first RC without alpha

- **WHEN** stable `X.Y.Z` is current and the next base needs an RC without a live alpha test build
- **THEN** the next allowed RC is a higher-base `rc.1` without an alpha release

#### Scenario: Alpha to first RC

- **WHEN** `X.Y.Z-alpha.N` is current and no RC exists for base `X.Y.Z`
- **THEN** the next allowed RC is `X.Y.Z-rc.1`

#### Scenario: RC defect returns to next alpha and next RC

- **WHEN** `X.Y.Z-rc.N` is followed by a defect fix and deployed testing is needed
- **THEN** preparation accepts `X.Y.Z-alpha.M` with the next unused alpha number and later accepts `X.Y.Z-rc.K` with the next unused RC number

#### Scenario: RC defect fix to next RC without alpha

- **WHEN** `X.Y.Z-rc.N` is followed by a defect fix and no live alpha test is needed
- **THEN** preparation accepts the next unused same-base RC without an alpha release
- **AND** the already issued RC stays unchanged

#### Scenario: No higher-base prerelease before stable

- **WHEN** an alpha or RC for base `X.Y.Z` is active and its stable release is not published
- **THEN** preparation refuses a higher-base alpha or RC

#### Scenario: Stable starts the next base

- **WHEN** stable `X.Y.Z` is published
- **THEN** the next base `X.Y.(Z+1)` or greater MAY start with `alpha.1` or `rc.1`

#### Scenario: Legacy migration only

- **WHEN** the current version is the legacy `11.0.0-rc141`
- **THEN** preparation accepts only `11.1.0-alpha.1` under the new format and refuses further legacy-spelling releases

### Requirement: Retry-safe release preparation

Release preparation SHALL derive the source version from committed `HEAD`, not from an uncommitted working tree, and SHALL make a failed preparation rerunnable for the same target. A rerun MUST preserve unrelated working-tree changes and MUST NOT reset, stash or revert them; a working tree carrying a different target version is refused without writes.

#### Scenario: Generator failure then retry

- **WHEN** version preparation fails during generation after writing target versions
- **THEN** rerunning the same release command from the same committed HEAD succeeds and preserves unrelated working-tree files

#### Scenario: Gate failure then retry

- **WHEN** the release gate fails after version preparation
- **THEN** rerunning the same release command for the target version validates the transition from `HEAD`, reruns the gate, and succeeds without resetting the tree

#### Scenario: Different working-tree target refused

- **WHEN** the working tree carries a version different from committed `HEAD` and from the requested target
- **THEN** preparation refuses before writing any file

#### Scenario: Stable retry after failure

- **WHEN** stable preparation fails during generation or the gate after writing target versions and the same command with the same source RC is rerun
- **THEN** preparation skips the first-attempt pre-bump check, validates the transition from `HEAD`, regenerates, rechecks content equivalence and succeeds

#### Scenario: Change between stable attempts refused

- **WHEN** a vendored runtime file or unrelated lockfile content changes between two stable preparation attempts
- **THEN** the successful-generation equivalence check against the transformed RC tag tree refuses the stable promotion

### Requirement: Owner-requested stable release

A stable `X.Y.Z` release SHALL be published only on an explicit owner request naming the stable version and a published same-base RC tag. Its tree SHALL equal the RC tag tree after deterministic version transforms, except release notes and archive-only `openspec/` records (specs or archive additions/edits, and active-change deletions matched in the archive). Other `openspec/` edits, unrelated lockfile content or vendored runtime changes MUST NOT pass.

#### Scenario: Stable without owner request

- **WHEN** no explicit owner request naming the stable version and source RC exists
- **THEN** the agent MUST NOT publish the stable release

#### Scenario: Stable from the named RC

- **WHEN** the owner requests stable `X.Y.Z` from a published `X.Y.Z-rc.N`
- **THEN** the stable release preserves that RC tag's product content and is based on the named published RC

#### Scenario: No unrelated dependency update

- **WHEN** a stable release promotes its source RC
- **THEN** unrelated dependency updates, including automatic DSH pin updates, MUST NOT be included

#### Scenario: Missing or different RC refused

- **WHEN** the stable request names an absent, unpublished, or different-base RC tag
- **THEN** stable preparation refuses before writing the stable version

#### Scenario: Changed product content refused

- **WHEN** the tree differs from the named published RC tag outside release notes and archive-only `openspec/` records as defined above on the first attempt before the bump, or outside the deterministic version transforms and those preserved records after generation
- **THEN** stable preparation refuses to publish that content as stable

#### Scenario: Changed DSH pin refused

- **WHEN** stable preparation or its gate changes a DSH pin or non-internal dependency relative to the named RC tag
- **THEN** stable preparation refuses the promotion

#### Scenario: Changed vendored runtime refused

- **WHEN** a vendored runtime file under `packages/setup/node_modules` differs from the transformed RC tag tree
- **THEN** stable preparation refuses the promotion

#### Scenario: Unrelated lockfile content refused

- **WHEN** `pnpm-lock.yaml` contains a content change beyond the expected internal workspace version transforms
- **THEN** stable preparation refuses the promotion

#### Scenario: Archive merged after RC before stable

- **WHEN** a verified RC has been archived and only archive-only `openspec/` records changed (spec edits, archived files and removed active files matched in the exact `YYYY-MM-DD-<name>` archive) before the owner requests stable
- **THEN** stable preparation accepts the promotion while preserving the RC product content

#### Scenario: Non-archive OpenSpec change refused

- **WHEN** `openspec/config.yaml`, an active change or another `openspec/` path changes outside the archive-only boundary after the RC
- **THEN** stable preparation refuses the promotion
#### Scenario: Normal regeneration accepted

- **WHEN** the version bump and normal generation produce only the deterministic transformed tree and release notes or archive-only OpenSpec records
- **THEN** stable preparation accepts the promotion

### Requirement: Release-only CI validation for prereleases

Alpha and RC release commits SHALL enter release-only CI before DSH matrix resolution. That route MUST skip the entire validation job: DSH lookup, CLI install, build, drift and generation checks, type-check, lint, Vitest, repository scans, composition, and installer exercise. Only a main-branch push changing the shared version to strict alpha or RC qualifies; failure to classify MUST fail closed.

#### Scenario: Alpha release skips validation

- **WHEN** a push to `main` changes the shared version from its parent to a strict alpha version
- **THEN** the workflow selects release-only CI for that commit
- **AND** the validation job is skipped
- **AND** the release gate runs without requiring that validation job

#### Scenario: RC release skips validation

- **WHEN** a push to `main` changes the shared version from its parent to a strict RC version
- **THEN** the workflow selects release-only CI for that commit
- **AND** the validation job is skipped
- **AND** the release gate runs without requiring that validation job

#### Scenario: Pull request with a prerelease version validates

- **WHEN** a pull request carries a strict alpha or RC version
- **THEN** it retains validation and cannot select the release-only route

#### Scenario: Ordinary push with an unchanged prerelease version validates

- **WHEN** a push to `main` keeps a strict alpha or RC version unchanged from its parent
- **THEN** it retains validation and cannot publish through the release-only route

#### Scenario: Legacy or other prerelease version validates

- **WHEN** a version-changing push uses valid semver in a legacy, beta, or other unsupported channel
- **THEN** it retains validation and does not replace the release gate's channel refusal

#### Scenario: Manual validation dispatch validates

- **WHEN** a manual dispatch has no recovery SHA
- **THEN** it retains validation and cannot select the release-only route

#### Scenario: Classification failure fails closed

- **WHEN** the candidate commit, parent version, or shared version cannot be read or is not valid semver
- **THEN** classification fails
- **AND** the run cannot skip validation or publish

### Requirement: Full validation for stable releases

A stable release commit on `main` and a verified stable recovery dispatch SHALL run full validation: every configured Vitest test, not affected-module selection, and composition and installer exercises regardless of changed paths, besides existing build, drift, generation, type-check, lint, and repository checks. The release gate MUST NOT permit stable publication unless full validation succeeds.

#### Scenario: Version-only stable release runs the full suite

- **WHEN** a stable release commit changes only version manifests, the lockfile, release notes, or archived OpenSpec records
- **THEN** every configured Vitest test runs instead of the affected-module selection

#### Scenario: Stable release runs installation exercises

- **WHEN** a stable release commit has no setup-affecting changed path
- **THEN** composition validation and the throwaway installer exercise still run for the newest compatible DSH version

#### Scenario: Stable validation failure blocks publication

- **WHEN** any stable validation step fails
- **THEN** the release gate does not run as a successful prerequisite
- **AND** no market version or GitHub Release is published for that commit

#### Scenario: Stable recovery runs full validation

- **WHEN** a verified recovery dispatch names a stable release commit
- **THEN** the run executes full validation before the recovery gate

#### Scenario: Stable version without a bump is not a release

- **WHEN** a main-branch push does not change an existing stable version
- **THEN** it retains affected-module validation and cannot publish as a stable release

### Requirement: Local release preparation gates

Local release preparation SHALL retain its channel gates independently of CI. Alpha SHALL run the static gate and skip affected-module Vitest. RC and stable SHALL run the full preparation gate. A CI route MUST NOT remove or weaken these local preparation gates.

#### Scenario: Alpha local preparation

- **WHEN** an alpha release is prepared locally
- **THEN** the static gate runs
- **AND** affected-module Vitest is skipped

#### Scenario: RC local preparation

- **WHEN** an RC release is prepared locally
- **THEN** the full preparation gate runs

#### Scenario: Stable local preparation

- **WHEN** a stable release is prepared locally
- **THEN** the full preparation gate runs

### Requirement: Channel-specific release gates

Alpha releases MAY publish with a blocked Hindsight report. RC requires a passing report; an owner-requested interim RC carrying `Hindsight-Interim-Release: owner-requested` while Hindsight uses the old flow MAY publish with only a structurally valid blocked report without failed checks, is not a verified delivery RC, and does not complete delivery. Stable requires a passing report. The release gate MUST enforce this policy on every route, including release-only CI.

#### Scenario: Alpha with blocked acceptance

- **WHEN** an alpha release is prepared while the Hindsight acceptance report is blocked
- **THEN** the release gate MUST allow publication without an owner-requested trailer

#### Scenario: Release-only RC applies Hindsight acceptance

- **WHEN** an RC release uses release-only CI
- **THEN** the release gate still evaluates Hindsight acceptance before publication
- **AND** a blocked report without the interim trailer refuses publication

#### Scenario: RC without interim exception refuses blocked acceptance

- **WHEN** an RC release has a blocked Hindsight report without the owner-requested interim trailer
- **THEN** the release gate MUST refuse publication

#### Scenario: Owner-requested interim RC with blocked acceptance

- **WHEN** an RC release commit carries `Hindsight-Interim-Release: owner-requested`, all active and archived reports validate, and the Hindsight report is structurally valid blocked without failed checks while Hindsight uses the old flow
- **THEN** the release gate MUST allow publication as a prerelease, not as an acceptance pass or verified delivery RC; interim RC does not complete delivery

#### Scenario: Stable requires full verification

- **WHEN** a stable release has a blocked Hindsight acceptance report
- **THEN** the release gate MUST refuse publication

### Requirement: Prerelease publication status

Alpha and RC releases SHALL be published as prereleases and MUST NOT be marked latest. Stable releases SHALL be published as normal releases eligible to be latest.

#### Scenario: Alpha or RC GitHub Release

- **WHEN** the release workflow creates a GitHub Release for an alpha or RC version
- **THEN** the Release MUST be marked prerelease and MUST NOT be marked latest

#### Scenario: Stable GitHub Release

- **WHEN** the release workflow creates a GitHub Release for a stable version
- **THEN** the Release is a normal release eligible to be latest
