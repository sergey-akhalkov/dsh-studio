# Spec Delta

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: Completed issue attribution

**Reason**: Detecting a completed implementation with no canonical `Fixes` directive belonged to the deleted Backlog release planner; the remaining CI scripts only collect the directives already present.

**Migration**: Collect completed issues from archived proposals that carry canonical `Fixes` directives; no missing-attribution detector remains.

### Requirement: Published release window

**Reason**: The release planner producing `no_changes` and automatic release boundaries belongs to the deleted Backlog automation.

**Migration**: Choose and inspect the release version explicitly with the repository release scripts; no Backlog planner remains.

### Requirement: Pinned release exclusions

**Reason**: Preparation of automated Backlog release commits and their pinned exclusions is removed.

**Migration**: Manual releases use explicit version preparation and the existing CI release-note checks.

### Requirement: Release job registration

**Reason**: The Backlog registry and its release job are deleted with `@dsh-studio/plugin-backlog`.

**Migration**: Daily release is no longer scheduled; manual release preparation remains in the repository release scripts.

### Requirement: Daily release scheduling

**Reason**: No Backlog scheduler remains to create or manage a daily release task.

**Migration**: Remove any Backlog release task and use the manual release procedure.

### Requirement: Release Host tool

**Reason**: The `backlog_release` Host tool is deleted with the Backlog plugin.

**Migration**: Use the repository release scripts and CI; no Backlog release tool is available.

### Requirement: Shared release planning and exclusive initiation

**Reason**: Both actions named here belong to the deleted Backlog implementation and release tools.

**Migration**: Manual release preparation uses the repository release scripts; no Backlog daily planner remains.

### Requirement: Deterministic semantic version selection

**Reason**: Automatic next-version selection is performed by the deleted Backlog release Host, not by the remaining manual release scripts.

**Migration**: Choose the release version explicitly with `release:prepare`; no automatic Backlog version selection remains.

### Requirement: Prepared release notes

**Reason**: The deleted Backlog Host generated the canonical prepared notes file.

**Migration**: Use the existing manual release notes path; no Host-canonical notes file is prepared automatically.

### Requirement: Product-name runs in release summaries

**Reason**: This validation guarded summaries generated by the deleted Backlog release Host.

**Migration**: Manual release notes use the repository's existing release-note validation at the CI boundary.

### Requirement: Substantive English release summaries

**Reason**: This validation guarded summaries generated by the deleted Backlog release Host.

**Migration**: Manual release notes use the existing CI release-note checks.

### Requirement: Deterministic release inventory entries

**Reason**: The Host-rendered inventory belongs to the deleted Backlog release preparation.

**Migration**: Manual release notes use the existing release workflow; no Host inventory renderer remains.

### Requirement: Isolated release preparation

**Reason**: Automated release preparation in the dedicated Backlog checkout and lock is removed.

**Migration**: Prepare manual releases through the repository release scripts and CI.

### Requirement: Exclusive release notes file

**Reason**: Host-owned exclusive release-note preparation is removed with Backlog.

**Migration**: The manual release procedure keeps its existing notes handling; no Backlog ownership proof or cleanup runs.

### Requirement: Approved vendored runtime dependency outputs

**Reason**: Host-owned release tree ownership checking is removed with Backlog.

**Migration**: Repository validation continues to enforce vendored dependency integrity; no Backlog preparation tree is created.

### Requirement: Preparation ownership proof

**Reason**: Host-owned prepared-tree ownership is removed with Backlog.

**Migration**: Review release trees through the normal Git diff and CI checks.

### Requirement: Failed preparation cleanup

**Reason**: The Host-owned prepared tree and its cleanup are removed with Backlog.

**Migration**: Manual release recovery uses Git and CI evidence.

### Requirement: Complete local release gate

**Reason**: The Backlog Host orchestrated the release commit and its gate; the manual release gate remains documented in repository instructions.

**Migration**: Use the repository's documented release checks and `release:prepare`; no Host release commit is created.

### Requirement: Long release command timeout

**Reason**: Host-managed release preparation commands are removed with Backlog.

**Migration**: Run manual release commands in the foreground or as managed jobs with their own timeouts.

### Requirement: Guarded GitHub App publication

**Reason**: The Backlog Host's GitHub App publication path is removed; Backlog App installation and publication are retired.

**Migration**: Publish manual releases through the existing GitHub Actions release workflow and owner-authorized push.

### Requirement: Unconfirmed release availability blocks publication

**Reason**: This guard belongs to the deleted Backlog Host publication path.

**Migration**: CI release publication keeps its existing release checks; no Backlog publication path remains.

### Requirement: Release kill switch

**Reason**: The Backlog release job's enabled flag is removed with the job.

**Migration**: Remove the Backlog release job configuration; manual releases are initiated explicitly by the owner.

### Requirement: Durable release recovery

**Reason**: Persistent `.dsh/backlog/release` state belongs to the removed Backlog automation.

**Migration**: Recover an interrupted manual release from Git and GitHub evidence; no Backlog state is created.

### Requirement: Release monitoring and single escalation

**Reason**: The Backlog monitor and its `backlog_release status` reconciliation are deleted.

**Migration**: Use repository release checks and issue/PR evidence; no automated Backlog escalation runs.

### Requirement: Explicit single-machine activation

**Reason**: There is no Backlog release scheduler to activate.

**Migration**: Remove the Backlog release job from the owner's machine configuration; manual release needs no activation gate.

## ADDED Requirements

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
