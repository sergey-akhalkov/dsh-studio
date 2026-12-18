# Spec Delta

## MODIFIED Requirements

### Requirement: Legacy row targets refused in the development profile

The development command SHALL inspect the effective development patch before it writes the patch or starts the host, using its own `cordis.patch.yml` or the Desktop patch it would seed from. A `dsh-setup-*` row id with a current `dsh-studio-*` counterpart MUST stop the command before the host or watcher starts and name each stale id and retarget. The command MUST NOT rewrite the Desktop patch or remove user entries. A retired id with no counterpart stays a no-op.

#### Scenario: Empty profile seeded from a legacy Desktop

- **WHEN** the development profile's patch is empty and the Desktop patch it would be seeded from contains a `dsh-setup-hindsight` entry that disables Hindsight
- **THEN** the command stops before writing the patch or starting the host, names the stale id and the `dsh-studio-hindsight` retarget, and leaves the Desktop files unchanged

#### Scenario: Reused profile with a stale opt-out

- **WHEN** a reused development profile's own patch carries a first-party `dsh-setup-*` row id with a current counterpart, including a disabled Hindsight entry
- **THEN** the command stops with the same retarget instruction and preserves the profile's other user entries

#### Scenario: Retired id does not block

- **WHEN** the effective patch carries only retired ids with no current counterpart, such as `dsh-setup-serena` or a removed desktop automation guidance id
- **THEN** the command proceeds, preserves those patch entries, and reports no retarget for them

#### Scenario: Clean profile unchanged

- **WHEN** the effective patch carries no stale first-party row id
- **THEN** the command keeps the existing reconcile, mirror, and page-written-settings behavior

### Requirement: Retired first-party packages are managed

The development command SHALL manage the retired `@dsh-setup/plugin-delegation-rules` package and both scope identities of the retired desktop automation guidance package. Reconciliation MUST remove their dependencies and selections from a reused development profile. The read-only Desktop mirror MUST omit them. Unrelated user bundles and dependencies MUST be preserved, and no retired plugin runtime may mount.

#### Scenario: Reused dev profile with the retired plugin

- **WHEN** a reused development profile selects or depends on `@dsh-setup/plugin-delegation-rules`
- **THEN** the command removes it, keeps the unrelated user bundles, and links the requested development selection

#### Scenario: Legacy Desktop with the retired plugin

- **WHEN** the Desktop mirror contains `@dsh-setup/plugin-delegation-rules` and unrelated user bundles
- **THEN** the mirrored selection omits the retired plugin and keeps the unrelated bundles

#### Scenario: Reused profile with retired desktop guidance

- **WHEN** a reused development profile records the retired desktop automation guidance package under `@dsh-studio/`, `@dsh-setup/`, or both, as a dependency, a bundle selection, or both
- **THEN** reconciliation removes every recorded retired package identity, preserves unrelated dependencies and selections, and links the requested development package

#### Scenario: Desktop mirror with retired desktop guidance

- **WHEN** the Desktop manifest or existing local development selection contains either identity of the retired desktop automation guidance package
- **THEN** the mirror omits both identities from its installation plan and bundle selection, preserves unrelated bundles including any independently selected Computer use bundle, and leaves Desktop unchanged

#### Scenario: Retired guidance requested directly

- **WHEN** a contributor requests the removed desktop automation plugin through `--plugin`
- **THEN** the development command rejects it as an unknown workspace plugin before starting the host or watcher
