# Spec Delta

## MODIFIED Requirements

### Requirement: Publication gate

Index publication for a stable release MUST occur only after the full validation and composition checks succeed for the release commit. For an alpha or RC release, publication MUST occur only after the release gate verifies the version-changing commit and enforces its Hindsight acceptance policy. A failed gate or deployment MUST leave the previously published index in place.

#### Scenario: Failed validation

- **WHEN** full validation fails for a stable release candidate
- **THEN** no new index is deployed and the previously published index remains readable

#### Scenario: Release-only prerelease publication

- **WHEN** an alpha or RC release commit passes the release gate after release-only CI
- **THEN** the generated index and icons are deployed without a validation job

#### Scenario: Failed prerelease gate

- **WHEN** an alpha or RC release fails the release gate, including the applicable Hindsight acceptance policy
- **THEN** no new index is deployed and the previously published index remains readable

#### Scenario: Successful release

- **WHEN** full validation, the release gate, and composition checks succeed for a stable release commit
- **THEN** the generated index and icons are deployed as one atomic publication

### Requirement: GitHub Release publication

Release tag `v<version>` SHALL publish a GitHub Release only after the applicable release gate and
Pages deployment succeed. Automated bodies SHALL use tracked prepared notes; manual bodies SHALL use
generated notes, with the `v2.0.0` migration note added. A failed stable validation, release gate, or
deployment MUST publish no Release. Reruns MUST leave an existing Release and its notes unchanged.

#### Scenario: Successful release

- **WHEN** full validation, the release gate, and the Pages deployment succeed for an automated stable tag `v<version>`
- **THEN** a GitHub Release for `v<version>` exists whose body matches the prepared tracked notes

#### Scenario: Successful prerelease release

- **WHEN** the release gate and Pages deployment succeed for a manual alpha or RC tag `v<version>` after release-only CI
- **THEN** a prerelease GitHub Release for `v<version>` exists with notes generated from repository history
- **AND** no validation job is required for that publication

#### Scenario: Successful manual release

- **WHEN** the release gate and Pages deployment succeed for a manual stable release tag `v<version>` without prepared notes
- **THEN** a GitHub Release for `v<version>` exists with notes generated from repository history

#### Scenario: First release includes the migration note

- **WHEN** tag `v2.0.0` passes its release gate and the Pages deployment
- **THEN** the Release body contains the applicable prepared or generated notes and the tracked `release-notes/v2.0.0.md` migration note

#### Scenario: Failed validation

- **WHEN** full validation fails for a stable tagged commit
- **THEN** no GitHub Release is created for that tag

#### Scenario: Failed prerelease gate

- **WHEN** the release gate fails for an alpha or RC tagged commit
- **THEN** no GitHub Release is created for that tag

#### Scenario: Failed Pages deployment

- **WHEN** the release gate passes but the Pages deployment fails
- **THEN** no GitHub Release is created for that tag and the previously published index remains in place

#### Scenario: Rerun with an existing Release

- **WHEN** the release workflow runs again for a tag whose GitHub Release already exists
- **THEN** the run leaves that Release and its notes unchanged and does not fail on its existence
