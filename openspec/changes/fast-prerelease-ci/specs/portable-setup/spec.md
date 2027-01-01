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

### Requirement: Dependency-contained plugins

The setup bundle MUST declare every repository plugin package its patch mounts as a dependency, so one installation provides all plugin code. A configuration-only adapter row MAY mount a Harness-provided package, which MUST NOT be duplicated as a dependency. Read-only reviewer preset declarations MAY name Harness-provided packages without dependencies. Stable validation MUST enforce this containment; prerelease release-only CI MAY publish without that check.

#### Scenario: Fresh profile

- **WHEN** the setup bundle is installed into a profile that declares none of the plugin packages
- **THEN** every plugin module referenced by the setup patch resolves and mounts

#### Scenario: Missing dependency detection

- **WHEN** stable release validation finds a plugin row in the setup patch whose repository package is absent from the setup bundle's dependencies
- **THEN** validation fails before publication

#### Scenario: Self-contained git installation

- **WHEN** the setup bundle is installed from its commit-pinned git spec
- **THEN** every declared plugin package's code arrives with that single installation, without a registry lookup or an additional install step

#### Scenario: Harness-provided adapter target

- **WHEN** the setup patch contains a configuration-only adapter row that names a package shipped with the Harness
- **THEN** the setup manifest does not declare that package as a dependency, and the row resolves from the Harness installation without a second copy

#### Scenario: Harness-provided preset declaration

- **WHEN** the setup patch contains a `preset-goal-validator` declaration that names `@deepseek-ai/dsh-agent-preset` and Harness-provided read-only tool plugins
- **THEN** the setup manifest does not declare those Harness packages as dependencies, the declaration mounts, and the goal-loop validator scope applies the read-only allowlist

#### Scenario: Prerelease skips dependency validation

- **WHEN** an alpha or RC release uses release-only CI
- **THEN** missing-dependency validation does not run before publication
- **AND** the package manifests still declare repository plugin dependencies

### Requirement: Generated composition patch

The setup bundle's patch MUST be generated from per-plugin composition fragments, and the committed patch MUST be reproducible from them. Stable validation MUST fail when the committed patch differs from the generated result. Alpha and RC release-only CI MAY publish without that validation.

#### Scenario: Regeneration

- **WHEN** a plugin composition fragment changes
- **THEN** the generator updates the setup patch, and stable validation reports a non-reproducible patch until the committed file is regenerated

#### Scenario: Prerelease preserves committed patch

- **WHEN** an alpha or RC release publishes after release-only CI
- **THEN** generation drift is not checked in CI
- **AND** the committed composition patch remains the distribution input

### Requirement: Compatibility declaration and release gate

Every published package SHALL declare an `engines.dsh` range covering supported DSH versions, with an
open floor (no upper ceiling) so newer DSH versions need no package release. That range MUST be the
installer's only version allowlist; the repository MUST NOT keep a separate exact-version list. The
installer SHALL accept every DSH version at or above the floor and MUST reject every version below it
before changing anything, naming the range and the next action. Stable releases MUST pass composition
and throwaway-installer exercises for the newest published DSH version satisfying the range, whether
stable or rc; alpha and RC keep the range and installer enforcement without those CI exercises. The
floor and runtime MUST NOT add matrix entries. Registry lookup failure MUST block stable validation,
naming the unavailable lookup instead of falling back to a lower-bound matrix.

#### Scenario: Unsupported runtime

- **WHEN** a user installs a package on a DSH version outside its `engines.dsh` range
- **THEN** DSH refuses the installation and reports the unmet requirement

#### Scenario: Composition validation

- **WHEN** a stable release candidate is validated
- **THEN** the DSH CLI composes a temporary profile with the setup bundle installed and the check passes for the newest published matching version, and the installer passes its throwaway-profile exercise on it

#### Scenario: Installer preflight

- **WHEN** the installer runs on a DSH version outside the range
- **THEN** it reports the range and the next action and changes nothing

#### Scenario: In-range prerelease accepted

- **WHEN** the installed DSH version satisfies `engines.dsh` but was never named in a version list
- **THEN** the installer reports the version and proceeds with the installation

#### Scenario: Below the floor rejected

- **WHEN** the installed DSH version sorts below the range's lower bound (for example `0.2.1-rc.2`)
- **THEN** the installer reports the range and the next action and changes nothing

#### Scenario: Newer than the floor accepted

- **WHEN** the installed DSH version is newer than the declared open floor and not excluded by any
  explicit clause in `engines.dsh`
- **THEN** the installer reports the version and proceeds with the installation

#### Scenario: Release gate follows the range

- **WHEN** a newly published DSH version satisfies the range
- **THEN** the next stable release validation tests it without a version-list edit, and the release is blocked unless it passes

#### Scenario: Registry unavailable during validation

- **WHEN** the published-version lookup fails during stable validation
- **THEN** the prepare job fails with the lookup error and stable publication is blocked until the newest version can be resolved

#### Scenario: Prerelease does not run compatibility exercises

- **WHEN** an alpha or RC release passes its release gate after release-only CI
- **THEN** publication does not require the DSH version lookup, composition exercise, or installer exercise
- **AND** its packages still declare `engines.dsh` and the installer still enforces that range
