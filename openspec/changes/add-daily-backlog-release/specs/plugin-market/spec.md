# Spec Delta

## MODIFIED Requirements

### Requirement: GitHub Release publication

A release tag `v<version>` that passes the release gate SHALL publish a GitHub Release for that tag.
For an automated release, the body SHALL match the tracked prepared notes consumed through the
release notes file. For a manual release, the body SHALL contain notes GitHub generates from
repository history. For the first release under the `dsh-studio` identity, the body SHALL also
include the tracked `docs/release-notes/v2.0.0.md` migration note. A tag whose validation or Pages
deployment fails MUST publish no Release, and a workflow rerun for a tag whose Release already
exists MUST leave that Release and its notes unchanged.

#### Scenario: Successful release

- **WHEN** validation and the Pages deployment succeed for an automated release tag `v<version>`
- **THEN** a GitHub Release for `v<version>` exists whose body matches the prepared tracked notes

#### Scenario: Successful manual release

- **WHEN** validation and the Pages deployment succeed for a manual release tag `v<version>` without prepared notes
- **THEN** a GitHub Release for `v<version>` exists with notes generated from repository history

#### Scenario: First release includes the migration note

- **WHEN** tag `v2.0.0` passes validation and the Pages deployment
- **THEN** the Release body contains the applicable prepared or generated notes and the tracked `docs/release-notes/v2.0.0.md` migration note

#### Scenario: Failed validation

- **WHEN** validation fails for a tagged commit
- **THEN** no GitHub Release is created for that tag

#### Scenario: Failed Pages deployment

- **WHEN** validation passes but the Pages deployment fails
- **THEN** no GitHub Release is created for that tag and the previously published index remains in place

#### Scenario: Rerun with an existing Release

- **WHEN** the release workflow runs again for a tag whose GitHub Release already exists
- **THEN** the run leaves that Release and its notes unchanged and does not fail on its existence
