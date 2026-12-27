## MODIFIED Requirements

### Requirement: Non-destructive owner-profile verification

The repository SHALL provide a dogfood command that verifies installation on a throwaway Desktop copy without writing the live profile, disturbing another Harness home, or stopping or restarting the Harness. The installer MUST refuse to close the Harness hosting the calling shell. Dogfood MUST refuse legacy copies, copy retained archives before composition, and preserve effective owner settings except for missing explicitly retired rows. For a surviving owner-patched row that specifies only `disabled` on `dsh-studio-observability`, dogfood SHALL preserve the owner's flag while allowing the inherited non-owner `config` to change; every other surviving owner-patched row keeps strict comparison, and when the owner explicitly sets `config`, dogfood SHALL compare that config strictly.

#### Scenario: Dogfood on the owner's machine

- **WHEN** a developer runs the documented dogfood command from a shell hosted by the running Harness and the copied profile depends on or selects no legacy bundle
- **THEN** the installer runs against a throwaway copy of the profile, the composed copy shows the setup rows and defaults effective, every active owner-patched row keeps its effective config, the explicitly retired rows may be absent, and the live profile's files are byte-identical afterwards

#### Scenario: Live install from a hosted shell

- **WHEN** the installer is asked to target the `desktop` profile from a shell hosted by the running Harness
- **THEN** it stops before changing anything and points to the external-PowerShell and dogfood alternatives

#### Scenario: Retired adapter row override

- **WHEN** the owner's profile patch still targets a retired first-party static MCP adapter row such as `dsh-setup-nuphus-mcp`, and the installed composition omits that row
- **THEN** the dogfood preservation check reports the intended retirement, does not fail for the missing retired row, and still fails when an active owner-patched row disappears

#### Scenario: Retired lazy MCP row override

- **WHEN** the owner's profile patch still targets `dsh-setup-mcp-lazy` or `dsh-studio-mcp-lazy`, and the installed composition omits that row
- **THEN** the dogfood preservation check reports the intended retirement and does not fail for the missing retired row

#### Scenario: Owner-only disabled inherits changed defaults

- **WHEN** the owner's profile patch sets only `disabled` on `dsh-studio-observability` and the inherited setup `config` changes in a setup update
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

### Requirement: Read-only reviewer preset

The setup patch SHALL include a `preset-goal-reviewer` declaration from the goal-continuity fragment. The declaration SHALL expose only read-only tools and no write-capable tool. The goal-continuity gate SHALL apply the reviewer-scoped allowlist through the reviewer child's own scope; inherited global mutation tools MUST be filtered. The preset SHALL NOT rely on the session sandbox. A profile MAY override it; the gate treats a missing or non-read-only preset as unavailable.

#### Scenario: Fresh installation

- **WHEN** the setup is installed into a profile with no preset override
- **THEN** the composed profile contains `preset-goal-reviewer`, the preset exposes only read-only tools, and the gate applies the reviewer allowlist to the child

#### Scenario: Inherited global tools

- **WHEN** `delegate`, `edit`, `write`, and `pwsh` are mounted globally in the profile
- **THEN** the gate's child-scope allowlist exposes none of them

#### Scenario: Mutation attempt is denied

- **WHEN** the reviewer running under the preset attempts a mutation route
- **THEN** the tool is unknown or denied

#### Scenario: Sandbox independence

- **WHEN** the parent session has an explicit `danger-full-access` override
- **THEN** the reviewer's effective tool surface is still the read-only allowlist, because the allowlist and not the sandbox is the enforcement

#### Scenario: Profile override

- **WHEN** the profile patch overrides or disables `preset-goal-reviewer`
- **THEN** the profile declaration wins and the gate uses it only while its effective tool surface is read-only, otherwise treats the review as unavailable

#### Scenario: Single setup bundle

- **WHEN** the setup bundle is installed without a separate preset bundle
- **THEN** the preset declaration is present and the composed profile selects it through the goal-continuity gate

### Requirement: Retired identity ids

An id with no current counterpart MUST keep its original spelling in migration instructions. The documentation SHALL describe retired delegation, adapter, lazy MCP, and desktop guidance rows as inert without a replacement plugin or first-party row, explain that a profile-owned static `@deepseek-ai/dsh-mcp-client` row supplies an MCP server, and explain that an independently selected standalone bundle provides its row until the user removes it.

#### Scenario: Delegation-rules retirement documented

- **WHEN** the installation documentation is read
- **THEN** it names no replacement plugin for the removed row

#### Scenario: Retired adapter opt-out documented

- **WHEN** the installation documentation is read
- **THEN** it explains that a retired adapter row controls no server, that the setup ships no lazy proxy row, and that a profile-owned static adapter supplies each server

#### Scenario: Retired lazy MCP row documented

- **WHEN** a profile retains an override for `dsh-setup-mcp-lazy` or `dsh-studio-mcp-lazy` and the installed composition contains no such row
- **THEN** the override remains inert, the documentation routes each server to a profile-owned static `@deepseek-ai/dsh-mcp-client` row, and the setup does not rewrite the profile patch

#### Scenario: Retired desktop guidance has no counterpart

- **WHEN** a profile retains an override for the retired desktop automation adapter or guidance row and the installed composition contains no such row
- **THEN** the override remains inert, the documentation offers no replacement first-party row or package, and the setup does not rewrite the profile patch

#### Scenario: Existing standalone installation

- **WHEN** a user reads the migration guidance for a previously selected standalone desktop automation bundle
- **THEN** the guide explains that the selection and dependency are independently owned and remain effective while selected, how to remove both to stop the standalone row, and that a setup update leaves profile-owned server definitions and global runtimes untouched

#### Scenario: Existing standalone lazy MCP installation

- **WHEN** a user reads the migration guidance for the removed Lazy MCP bundle
- **THEN** the guide explains that an independently selected standalone package and its dependency are user-owned, how to remove both, and that a setup update leaves profile-owned server definitions untouched

## REMOVED Requirements

### Requirement: Owner defaults and local precedence

**Reason**: The lazy MCP row is removed, so the requirement no longer includes it in the shipped owner defaults.

**Migration**: Profiles configure MCP servers with profile-owned static `@deepseek-ai/dsh-mcp-client` rows.

## ADDED Requirements

### Requirement: Owner defaults and profile-owned MCP

The setup patch SHALL carry the default model and reasoning effort, theme, UI preferences, agent preset selection, Agent teamwork for new root sessions, and the Observability map attributing tools and injected message source kinds to shipped plugins. The profile patch MUST retain precedence. The setup MUST NOT read or rewrite it.

#### Scenario: Fresh profile defaults

- **WHEN** the setup is installed into a profile whose own patch is empty
- **THEN** the setup's model, theme, UI, preset, and Agent teamwork defaults are effective without further configuration

#### Scenario: No shipped MCP server

- **WHEN** the setup is installed with no MCP override in the profile patch
- **THEN** the composed profile mounts no lazy MCP row or proxy tools and no static adapter row

#### Scenario: Local override

- **WHEN** the profile patch already sets a value that the setup also sets
- **THEN** the profile value is effective and the profile patch file is not modified by installation

#### Scenario: Profile-owned static adapter

- **WHEN** the profile patch adds a static `@deepseek-ai/dsh-mcp-client` row for its own server
- **THEN** the static adapter is effective and the setup ships no such static row

#### Scenario: Observability attribution default

- **WHEN** the setup is installed with no observability override in the profile patch
- **THEN** the composed observability row carries the shipped signal map, and the Observability view attributes a mapped tool to its plugin row
- **AND** the map carries no signal for disabled or removed MCP integrations
