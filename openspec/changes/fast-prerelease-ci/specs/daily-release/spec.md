# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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
