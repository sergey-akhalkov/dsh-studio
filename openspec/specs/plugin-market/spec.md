# plugin-market Specification

## Purpose

Defines the generated static catalog that makes the setup bundle and individual plugin bundles discoverable and installable through DSH's native plugin market, with immutable version pinning and host compatibility.

## Requirements

### Requirement: Format-1 index generation

The release process SHALL generate a JSON plugin market index conforming to format 1, containing one entry for the setup bundle and one entry for each published plugin bundle, with a localized market title and per-plugin display metadata.

#### Scenario: Release generation

- **WHEN** a release tag is created
- **THEN** the generator emits an index whose entries describe the setup bundle and every published plugin bundle.

#### Scenario: Invalid document rejection

- **WHEN** generated content violates a format-1 rule, such as a missing required field or an undeclared metadata reference
- **THEN** publication is blocked and the offending JSON path is reported.

### Requirement: Immutable version pinning

Every listed version MUST reference an immutable source: a 40-hex-digit git commit SHA plus the package directory path inside the repository. The listed version MUST equal the package manifest version, and the listed publish time MUST be the source commit time.

#### Scenario: Version entry

- **WHEN** the index lists version `X.Y.Z` of a package
- **THEN** the entry's commit resolves to the tagged source, the path resolves to that package directory, and the version matches the package manifest.

#### Scenario: Non-immutable source rejection

- **WHEN** a generated version lacks a commit SHA or package path
- **THEN** the generator fails instead of publishing a mutable reference.

### Requirement: Version accumulation

A release SHALL preserve every previously listed installable version of each package it still publishes, alongside the released version. A package absent from the current release MUST be omitted with all its versions. Regeneration MUST read the previous published document when one exists and MUST fail publication if that document cannot be read or fails validation.

#### Scenario: Second release

- **WHEN** a newer release is published for a package that remains in the market
- **THEN** the index lists the new version and the previous installable versions, each with its original commit, publish time, and engine range

#### Scenario: Unreadable previous index

- **WHEN** the previously published document cannot be read or fails format validation
- **THEN** publication stops and the previously deployed index remains in place

#### Scenario: Package withdrawn from publication

- **WHEN** the previous index lists multiple versions of a package that the current release no longer publishes
- **THEN** the new index contains no entry or version for that package, its icon is absent from the generated publication artifact, and other currently published packages retain their eligible version history

#### Scenario: Earlier setup releases remain installable

- **WHEN** a plugin is withdrawn while the setup bundle continues to be published
- **THEN** previously listed installable setup versions retain their original immutable source references, including versions whose historical distribution contained the withdrawn plugin

### Requirement: Compatibility annotation

Every listed version MUST copy the package manifest's `engines.dsh` range unchanged. A version whose range is missing, blank, or invalid MUST NOT be listed.

#### Scenario: Compatible version

- **WHEN** the running DSH version satisfies a listed version's `engines.dsh`
- **THEN** the market reports the version as installable.

#### Scenario: Incompatible version

- **WHEN** the running DSH version does not satisfy a listed version's `engines.dsh`
- **THEN** the market reports the version as incompatible and offers no install action for it.

### Requirement: Install-target mapping

Each listed version MUST map to the pnpm install specification that DSH uses for git sources: `git+<repository-url>#<commit>` followed by `&path:/<package-path>` when the package is not at the repository root.

#### Scenario: Discover install

- **WHEN** a user installs a listed version from Discover
- **THEN** the install uses the generated git specification and the installed package version equals the listed version.

### Requirement: Display metadata and icons

Each plugin entry SHALL provide a localized title and description with an English fallback, and an icon that is either a relative file published beside the index or an inline image within the format's size limit.

#### Scenario: Missing optional metadata

- **WHEN** a plugin declares no title in the index
- **THEN** the market displays the package name, and discovery still succeeds.

#### Scenario: Relative icon resolution

- **WHEN** an entry references `icons/<name>.svg`
- **THEN** the browser resolves it beside the index URL and the card renders the icon.

### Requirement: Static hosting constraints

The index and its icons SHALL be served from a public HTTPS origin at a stable URL, as a direct 200 response without redirects, and the URL SHALL be documented in the repository.

#### Scenario: Add index source

- **WHEN** a user adds the documented index URL in the Discover tab
- **THEN** DSH reads the index successfully and lists its plugins.

#### Scenario: Redirect or insecure source

- **WHEN** the documented URL redirects or uses plain HTTP
- **THEN** DSH refuses to read it and reports the configured source as failed.

### Requirement: Publication gate

Index publication for a stable release MUST occur only after the full validation and composition checks succeed for the release commit. For an alpha or RC release, publication MUST occur only after the release gate verifies the version-changing commit and enforces its Hindsight acceptance policy. A failed gate or deployment MUST leave the previously published index in place.

#### Scenario: Failed validation

- **WHEN** full validation fails for a stable release candidate
- **THEN** no new index is deployed and the previously published index remains readable.

#### Scenario: Release-only prerelease publication

- **WHEN** an alpha or RC release commit passes the release gate after release-only CI
- **THEN** the generated index and icons are deployed without a validation job

#### Scenario: Failed prerelease gate

- **WHEN** an alpha or RC release fails the release gate, including the applicable Hindsight acceptance policy
- **THEN** no new index is deployed and the previously published index remains readable

#### Scenario: Successful release

- **WHEN** full validation, the release gate, and composition checks succeed for a stable release commit
- **THEN** the generated index and icons are deployed as one atomic publication.

### Requirement: Update visibility

A newer release SHALL make previously installed setup or plugin bundles of the same package identity
report an available update, while older listed versions remain installable for users pinning a
specific release. The index SHALL list only the current `@dsh-studio` identity and MUST NOT list an
`@dsh-setup` package. A legacy 1.x installation SHALL NOT be reported as having an update to
`@dsh-studio/setup`: the new entry is a different package identity, and `release-notes/v2.0.0.md` names
the manual removal and reinstall migration.

#### Scenario: Newer version available

- **WHEN** the index lists a newer version of the installed `@dsh-studio` bundle
- **THEN** the market reports an update for that entry

#### Scenario: Older version pinned

- **WHEN** a user installs an older listed version of a `@dsh-studio` bundle
- **THEN** the entry's page offers that version and installation proceeds with its pinned commit

#### Scenario: Legacy identity is not an update

- **WHEN** a profile has `@dsh-setup/setup` installed and the index lists `@dsh-studio/setup`
- **THEN** the market reports no available update for the legacy bundle, the legacy package is not listed, and `release-notes/v2.0.0.md` names the removal-and-rerun migration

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

### Requirement: Discover route documentation

`README.md` SHALL show the Discover route for installing the setup market: enable the
Custom plugin markets bundle, open Discover, add the documented index URL, and select the
`dsh-studio` setup entry. It MUST include a screenshot of Discover with the `dsh-studio` market index
added, with descriptive alt text, and the tracked image and text MUST contain no machine path,
credential, or private session content. The image file `assets/discover-market.png` and the
descriptive alt text SHALL appear in `README.md`.

#### Scenario: Reader follows the guide

- **WHEN** a reader opens the README install section
- **THEN** the steps name the toggle, the tab, the index URL, and the `dsh-studio` setup entry, and a screenshot shows Discover with the `dsh-studio` market added

#### Scenario: Screenshot is accessible

- **WHEN** the screenshot is read as text or rendered without images
- **THEN** its alt text describes Discover with the `dsh-studio` index and setup entry, and the surrounding text still carries the full route

#### Scenario: No machine data in the tracked image

- **WHEN** the tracked repository is inspected
- **THEN** the screenshot shows no machine path, user name, credential, session title, or private content

#### Scenario: Renamed market shown

- **WHEN** the tracked image and its alt text are inspected
- **THEN** the image shows the `dsh-studio` market title and setup card, and neither the image nor the alt text carries the previous identity's name
