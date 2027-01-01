# Spec Delta

## MODIFIED Requirements

### Requirement: Prebuilt distribution

Packages installed from git SHALL include built runtime files generated from the tagged source and committed to it. No published package may require an install-time build script for normal installation. A stable release SHALL rebuild and reject differences from committed runtime; an alpha or RC MAY publish its committed runtime through release-only CI without rebuilding.

#### Scenario: Git installation without build approval

- **WHEN** a user installs the setup bundle or a plugin package from a commit-pinned git spec
- **THEN** no build step requires approval and no `allowBuilds` entry is necessary

#### Scenario: Reproducible published runtime

- **WHEN** a stable release rebuilds the published packages from the tagged source
- **THEN** the rebuilt runtime files match the committed files, and a difference blocks the release

#### Scenario: Prerelease publishes committed runtime

- **WHEN** an alpha or RC release uses release-only CI and publishes its committed packages
- **THEN** CI does not rebuild them
- **AND** installation from their commit-pinned source still needs no build script

#### Scenario: Build-script rejection

- **WHEN** a published package manifest declares a `prepare` or install-time build script
- **THEN** stable release validation fails

### Requirement: Compatibility declaration and release gate

Every published package SHALL declare an open-floor `engines.dsh` range for supported DSH versions.
That range MUST be the installer's only version allowlist. The installer SHALL accept versions at or
above the floor and reject lower versions before changing anything, naming the range and next action.
A stable release MUST pass composition and throwaway-installer exercises on the newest compatible
published DSH version. Alpha and RC releases keep the range and installer enforcement without those
CI exercises. Registry lookup failure MUST block stable validation.

#### Scenario: Unsupported runtime

- **WHEN** a user installs a package on a DSH version outside its `engines.dsh` range
- **THEN** DSH refuses the installation and reports the unmet requirement

#### Scenario: Composition validation

- **WHEN** a stable release candidate is validated
- **THEN** the DSH CLI composes a temporary profile with the setup bundle installed and the check passes for the newest published matching version, and the installer passes its throwaway-profile exercise on it

#### Scenario: Installer preflight

- **WHEN** the installer runs on a DSH version outside the range
- **THEN** it reports the range and changes nothing

#### Scenario: In-range prerelease accepted

- **WHEN** the installed DSH version satisfies `engines.dsh` but was never named in a version list
- **THEN** the installer reports the version and proceeds with the installation

#### Scenario: Below the floor rejected

- **WHEN** the installed DSH version sorts below the range's lower bound (for example `0.2.1-rc.2`)
- **THEN** the installer reports the range and changes nothing

#### Scenario: Newer than the floor accepted

- **WHEN** the installed DSH version is newer than the declared open floor and not excluded by any
  explicit clause in `engines.dsh`
- **THEN** the installer reports the version and proceeds with the installation

#### Scenario: Release gate follows the range

- **WHEN** a newly published DSH version satisfies the range
- **THEN** the next stable release validation tests it without a version-list edit, and the release is blocked unless it passes

#### Scenario: Registry unavailable during validation

- **WHEN** the published-version lookup fails during stable validation
- **THEN** the versions job fails with the lookup error and stable publication is blocked until the newest version can be resolved

#### Scenario: Prerelease does not run compatibility exercises

- **WHEN** an alpha or RC release passes its release gate after release-only CI
- **THEN** publication does not require the DSH version lookup, composition exercise, or installer exercise
- **AND** its packages still declare `engines.dsh` and the installer still enforces that range
