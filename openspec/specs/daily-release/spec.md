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

The existing CI `close-issues` job SHALL own automated issue closure after successful publication
and confirmation of the GitHub Release. It SHALL close eligible open issues as completed, preserve
comment-marker idempotency, skip closed, `wontfix`, and `invalid` issues, and verify its own outcome.

#### Scenario: Successful release closeout

- **WHEN** a release is published with eligible open issues
- **THEN** CI posts the release reference once per eligible issue and closes each as completed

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
