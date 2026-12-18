# Spec Delta

## MODIFIED Requirements

### Requirement: Non-destructive owner-profile verification

The repository SHALL provide a dogfood command that verifies installation on a throwaway Desktop copy without writing the live profile, disturbing another Harness home, or stopping or restarting the Harness. The installer MUST refuse to close the Harness hosting the calling shell. Dogfood MUST refuse legacy copies, copy retained archives before composition, and preserve effective owner settings except for missing explicitly retired rows. For a surviving owner-patched row that specifies only `disabled` on `dsh-studio-mcp-lazy` or `dsh-studio-observability`, dogfood SHALL preserve the owner's flag while allowing the inherited non-owner `config` to change; every other surviving owner-patched row keeps strict comparison, and when the owner explicitly sets `config`, dogfood SHALL compare that config strictly.

#### Scenario: Dogfood on the owner's machine

- **WHEN** a developer runs the documented dogfood command from a shell hosted by the running Harness and the copied profile depends on or selects no legacy bundle
- **THEN** the installer runs against a throwaway copy of the profile, the composed copy shows the setup rows and defaults effective, every active owner-patched row keeps its effective config, the explicitly retired rows may be absent, and the live profile's files are byte-identical afterwards

#### Scenario: Live install from a hosted shell

- **WHEN** the installer is asked to target the `desktop` profile from a shell hosted by the running Harness
- **THEN** it stops before changing anything and points to the external-PowerShell and dogfood alternatives

#### Scenario: Retired adapter row override

- **WHEN** the owner's profile patch still targets either retired first-party static MCP adapter row, including `dsh-setup-serena`, and the installed composition omits that row
- **THEN** the dogfood preservation check reports the intended retirement, does not fail for the missing retired row, and still fails when an active owner-patched row disappears

#### Scenario: Owner-only disabled inherits changed defaults

- **WHEN** the owner's profile patch sets only `disabled` on `dsh-studio-mcp-lazy` or `dsh-studio-observability` and the inherited setup `config` changes after the desktop automation server is removed
- **THEN** dogfood preserves the owner's `disabled` flag, accepts the changed inherited `config`, and reports no owner-config change

#### Scenario: Explicit owner config remains strict

- **WHEN** the owner's profile patch explicitly sets `config` on an active owner-patched row and the effective config in the composed copy differs
- **THEN** dogfood still reports the owner-config change as a failure

#### Scenario: Retired desktop guidance override

- **WHEN** the copied profile patch targets the removed desktop automation guidance row under its legacy or current identity and no independently selected standalone bundle provides that row, so it is absent after installation or absent from both compositions
- **THEN** the run accepts the missing retired row, reports its retirement, and leaves the profile patch unchanged

#### Scenario: Independently selected standalone still provides its row

- **WHEN** the target profile still records an independently installed standalone desktop automation bundle in its selection and dependency and that bundle provides its row
- **THEN** the setup neither removes the selection or dependency nor treats the existing row as a missing retired row, and the row remains user-owned until the user removes the standalone dependency and selection

#### Scenario: Surviving retired row changes

- **WHEN** an explicitly retired owner-patched row remains in both compositions and its effective owner configuration changes
- **THEN** the preservation check reports the change under the same comparison rules as any surviving owner-patched row

#### Scenario: Migrated profile keeps the orphaned delegation row

- **WHEN** the migrated owner profile's patch retains the inert `dsh-setup-delegation-rules` entry and an active owner-patched row is missing from the composed copy
- **THEN** the run accepts the orphaned entry as intended retirement and still fails for the missing active row

#### Scenario: Both retired overrides accepted

- **WHEN** the migrated owner profile's patch retains a retired adapter or guidance override and the orphaned `dsh-setup-delegation-rules` entry while every active owner-patched row keeps its effective config
- **THEN** the run accepts both retired overrides and reports no failure for either

#### Scenario: Legacy goal row accepted as retired, active current row still required

- **WHEN** the owner profile's patch still targets `dsh-setup-goal-continuity`, the composed copy has no row with that id, and every active owner-patched row including `dsh-studio-goal-continuity` keeps its effective config
- **THEN** the dogfood check accepts the legacy row as retired, warns that its owner config is not migrated automatically, and still fails when an active owner-patched row disappears

#### Scenario: Packed installation copied

- **WHEN** the migrated owner profile records a profile-local retained archive and the dogfood copy is composed with a fresh package store
- **THEN** the archive exists at the same relative path in the throwaway profile and the baseline composition resolves it

#### Scenario: Legacy owner profile refused

- **WHEN** the copied Desktop profile still depends on or selects the legacy setup or a standalone `@dsh-setup/plugin-*` bundle
- **THEN** the command stops before composing or installing, names the legacy bundles, points to the copy-only migration rehearsal, and leaves the copied and live profile files unchanged

### Requirement: Retired identity ids

An id with no current counterpart MUST keep its original spelling in migration instructions. The documentation SHALL route the removed `dsh-setup-delegation-rules` intent to the workflows `reviewers` map and shipped definitions, describe retired adapter and desktop guidance rows as no-ops only while the installed composition contains no such row, explain that an independently selected standalone bundle still provides its row until the user removes it, and explain how to control Serena through a lazy entry or a profile-owned static adapter.

#### Scenario: Delegation-rules migration documented

- **WHEN** the installation documentation is read
- **THEN** it names the workflows `reviewers` map and definitions as the removed row's replacement and offers no renamed plugin package

#### Scenario: Retired adapter opt-out documented

- **WHEN** the installation documentation is read
- **THEN** it explains that the retired `dsh-setup-serena` row controls no server, that a lazy opt-out requires removing Serena from the complete `servers` list, and that a profile-owned static adapter requires removing the corresponding lazy entry

#### Scenario: Retired desktop guidance has no counterpart

- **WHEN** a profile retains an override for the retired desktop automation adapter or guidance row and the installed composition contains no such row
- **THEN** the override remains inert, the documentation offers no replacement first-party row or package, and the setup does not rewrite the profile patch

#### Scenario: Existing standalone installation

- **WHEN** a user reads the migration guidance for a previously selected standalone desktop automation bundle
- **THEN** the guide explains that the selection and dependency are independently owned and remain effective while selected, how to remove both to stop the standalone row, and that a setup update leaves profile-owned server definitions and global runtimes untouched

## ADDED Requirements

### Requirement: Owner defaults and local precedence

The setup patch SHALL carry the default model and reasoning effort, theme, UI preferences, agent preset selection, Agent teamwork for new root sessions, the Observability map attributing tools and injected message source kinds to shipped plugins, and only `serena` in `dsh-studio-mcp-lazy` with no static MCP adapter row. The profile patch MUST retain precedence. The setup MUST NOT read or rewrite it.

#### Scenario: Fresh profile defaults

- **WHEN** the setup is installed into a profile whose own patch is empty
- **THEN** the setup's model, theme, UI, preset, and Agent teamwork defaults are effective without further configuration

#### Scenario: Serena lazy default

- **WHEN** the setup is installed with no MCP override in the profile patch
- **THEN** the composed profile lists exactly `serena` in `dsh-studio-mcp-lazy`, retains its 120000 ms tool-call timeout, and mounts no static adapter row

#### Scenario: Local override

- **WHEN** the profile patch already sets a value that the setup also sets
- **THEN** the profile value is effective and the profile patch file is not modified by installation

#### Scenario: Restore the static Serena adapter

- **WHEN** the profile patch adds a static `@deepseek-ai/dsh-mcp-client` row for `serena` and removes the lazy Serena entry
- **THEN** the static adapter is effective, the lazy row starts no Serena process, and the setup ships no such static row

#### Scenario: Observability attribution default

- **WHEN** the setup is installed with no observability override in the profile patch
- **THEN** the composed observability row carries the shipped signal map, and the Observability view attributes a mapped tool to its plugin row
- **AND** the map retains the lazy MCP and Serena signals and contains no signal for the removed desktop automation guidance

#### Scenario: Empty lazy server override

- **WHEN** a profile replaces the lazy row's complete configuration with `servers: []`
- **THEN** the composed lazy server list is empty, the proxy tools remain registered, and the shipped default is unchanged

### Requirement: Profile-owned Windows desktop control

Windows desktop control SHALL remain a profile-owned DSH capability. The setup MUST NOT ship a desktop automation MCP server, its guidance package or skill, an associated prerequisite or runtime inventory row, or an Observability signal for that integration. The setup and installer MUST NOT add, select, duplicate, or configure the experimental DSH Computer use bundle.

#### Scenario: Fresh installation without Computer use

- **WHEN** the setup or one-command installer runs against a profile without `@deepseek-ai/dsh-cua-bundle`
- **THEN** the installation adds no desktop automation package, guidance, server, dependency check, or `ui-cua` row and makes no Computer use bundle selection

#### Scenario: Existing Computer use selection

- **WHEN** the target profile already selects `@deepseek-ai/dsh-cua-bundle` with its `ui-cua` row
- **THEN** the setup update preserves that selection and its effective configuration without mounting a duplicate row

#### Scenario: Existing machine-local automation configuration

- **WHEN** a machine has a separately installed automation runtime or the profile patch defines its own MCP server
- **THEN** the setup update performs no global package installation or removal for that runtime and leaves the profile patch byte-identical

#### Scenario: Workflows view acceptance guidance

- **WHEN** a contributor follows the Windows live-acceptance instructions
- **THEN** the instructions use built-in DSH Computer use to inspect the accessibility tree of a Chromium window displaying the Workflows view on a throwaway Web host and require no third-party desktop automation server

## REMOVED Requirements

### Requirement: Nuphus migration reconciliation

**Reason**: The setup no longer distributes the Nuphus integration. Its former migration contract assumed a shipped lazy server and an opt-out that no longer exist.

**Migration**: A normal setup update removes only the setup-owned integration. Existing profile-owned servers, profile patches, global packages, and standalone selections remain independently managed; a selected standalone still provides its row until the user removes its dependency and selection. Retired row overrides remain inert only when the installed composition contains no such row. Serena retains its lazy default, static-adapter exclusivity, and documented override procedure.

### Requirement: Portable defaults and local precedence

**Reason**: The requirement's MCP default named the removed Nuphus server, so its scenarios no longer describe the shipped defaults.

**Migration**: Replaced by the added `Owner defaults and local precedence` requirement; every other shipped default is unchanged and the lazy row configures only `serena`.
