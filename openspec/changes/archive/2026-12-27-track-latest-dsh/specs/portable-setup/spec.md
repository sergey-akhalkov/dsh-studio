# Spec Delta

## MODIFIED Requirements

### Requirement: Compatibility declaration and release gate

Every published package SHALL declare an `engines.dsh` range covering the supported DSH versions. The
range SHALL have an open floor (no upper ceiling) so a newer DSH release is accepted without a package
release. That range MUST be the installer's only version allowlist, and the repository MUST NOT
maintain a separate exact-version list. The installer SHALL accept every DSH version at or above the
floor and MUST reject every version below it before changing anything, naming the range and the next
action. A release MUST be blocked unless the composed setup profile and the throwaway installer
exercise pass for the newest published DSH version satisfying the range, whether that version is a
stable release or an rc. The range's lower bound and the repository runtime MUST NOT add matrix
entries. When the registry cannot be queried, validation MUST fail and name the unavailable lookup
instead of falling back to a lower-bound matrix.

#### Scenario: Unsupported runtime

- **WHEN** a user installs a package on a DSH version below its `engines.dsh` floor
- **THEN** DSH refuses the installation and reports the unmet requirement

#### Scenario: Composition validation

- **WHEN** a release candidate is validated
- **THEN** the DSH CLI composes a temporary profile with the setup bundle installed and the check passes for the newest published matching version, and the installer passes its throwaway-profile exercise on it

#### Scenario: Installer preflight

- **WHEN** the installer runs on a DSH version below the floor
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
- **THEN** the next release validation tests it without a version-list edit, and the release is blocked unless it passes

#### Scenario: Registry unavailable during validation

- **WHEN** the published-version lookup fails during release validation
- **THEN** the versions job fails with the lookup error and publication is blocked until the newest version can be resolved
