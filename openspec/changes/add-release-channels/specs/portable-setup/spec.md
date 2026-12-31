# portable-setup Delta Spec

## ADDED Requirements

### Requirement: Explicit prerelease local checkout

Running the local installer from an alpha or RC checkout without explicit selection SHALL refuse before changing any profile and MUST name the explicit version or commit-pinned specification option. An explicit local prerelease selection SHALL install that exact version; a stable local checkout keeps its default local development path.

#### Scenario: Prerelease local checkout without parameters

- **WHEN** the installer runs from a local checkout whose setup version is alpha or RC and neither an explicit version nor a specification is supplied
- **THEN** the installer refuses before changing the profile and names the explicit selection options

#### Scenario: Explicit local prerelease selection

- **WHEN** the user supplies the matching explicit version or commit-pinned specification for a local alpha or RC checkout
- **THEN** the installer installs that exact prerelease and verifies the installed version

#### Scenario: Stable local checkout

- **WHEN** the installer runs from a local checkout whose setup version is stable and no explicit selection is supplied
- **THEN** the installer uses that local checkout as before

## MODIFIED Requirements

### Requirement: Update by rerunning the installer

Rerunning the documented install command SHALL update an existing `@dsh-studio/setup` installation to the newest stable setup version when no explicit version or commit spec is requested. Alpha and RC versions MUST NOT be selected by default; an explicit pin or commit spec MAY install a named prerelease. The installer MUST verify that the installed version equals the resolved version.

#### Scenario: Newer release available

- **WHEN** a newer stable release of `@dsh-studio/setup` is published and the user reruns the documented command on a profile that selects `@dsh-studio/setup`
- **THEN** the newer stable setup version is installed, the existing bundle selection keeps its order with the setup bundle last, and the run reports the installed version

#### Scenario: Newer prerelease ignored by default

- **WHEN** only a newer alpha or RC version of `@dsh-studio/setup` is published and the user runs the documented command without an explicit version or commit spec
- **THEN** the installer selects the newest stable version and does not upgrade to the prerelease

#### Scenario: Explicit prerelease pin

- **WHEN** the user passes an explicit version or commit-pinned git specification for an alpha or RC setup version
- **THEN** the installer installs that exact prerelease and verifies the installed version

#### Scenario: Refused 1.x rerun

- **WHEN** the user reruns the documented command on a 1.x profile that still selects `@dsh-setup/setup`
- **THEN** the run is refused as the legacy migration before changing any file, reports that removal and rerun are required, and does not treat the legacy profile as an update target
- **AND** legacy detection takes precedence even when the profile also selects `@dsh-studio/setup`, and installs or removes nothing during the run

#### Scenario: Already current

- **WHEN** the resolved stable version is already installed
- **THEN** the run changes no bundle selection and reports the installed version matching the resolved one

#### Scenario: Version mismatch after installation

- **WHEN** the installed setup version differs from the version the run resolved
- **THEN** the run fails the verification and names both versions

#### Scenario: Unresolvable release

- **WHEN** no stable market-index version and no stable release tag can be read
- **THEN** the run fails before changing the profile and names the override options for pinning a version or a package spec
