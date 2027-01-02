# Spec Delta

## MODIFIED Requirements

### Requirement: CI-owned issue closure

The existing CI `close-issues` job SHALL own automated closure only after a stable `X.Y.Z` publication and confirmed GitHub Release, including verified stable recovery. Alpha and RC MUST NOT close issues, post closeout comments or record closeout completion. It SHALL close eligible open issues as completed, preserve comment-marker idempotency, skip closed, `wontfix`, `invalid` and `retro` issues, and verify its own outcome.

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

- **WHEN** an issue is already closed or carries `wontfix`, `invalid` or `retro` at closeout time
- **THEN** CI skips that issue without reopening or commenting on it

#### Scenario: Retro hypothesis stays open after stable release

- **WHEN** a stable release is published with an archived proposal naming `Fixes #N` for an open issue carrying `retro`
- **THEN** CI leaves that issue open, posts no closeout comment, reports the protected skip and still records a successful closeout for the release

### Requirement: CI issue attribution from archived proposals

CI closeout SHALL collect completed issues from archived proposals using standalone `Fixes` directives in the release window, ignore `Refs` and incidental mentions, and exclude `wontfix`, `invalid` and `retro` issues from eligible completion.

#### Scenario: Extracting completed issues

- **WHEN** archived proposals contain repeated completion directives, reference directives, and incidental issue mentions
- **THEN** each eligible completed issue appears once
- **AND** reference-only issues are excluded

#### Scenario: Changes have no associated issues

- **WHEN** eligible changes have no associated issues
- **THEN** the changes remain eligible for release
- **AND** the completed issue set may be empty

#### Scenario: Protected retro issue is not eligible

- **WHEN** an archived proposal names a protected `retro` issue with `Fixes`
- **THEN** the issue is excluded from eligible completion even if the directive is present
