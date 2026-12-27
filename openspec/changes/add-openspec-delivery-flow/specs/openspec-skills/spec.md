# Spec Delta

## REMOVED Requirements

### Requirement: Official workflows without plugin-owned registration

**Reason**: The plugin now delivers the six official workflow skills from the selected managed CLI
and applies plugin-owned delivery guidance and a change-delegation pointer. Its previous promise to
register no workflow skills, skill provider, or always-on section no longer describes the product.

**Migration**: Use the automatic official skill delivery and delivery guidance addendum requirements
below. Local user/project skills still win under normal DSH precedence, and the plugin does not write
to project or user skill directories.

## ADDED Requirements

### Requirement: Automatic official skill delivery

The plugin SHALL materialize the six official workflow skills from the selected managed CLI into
`<cacheDir>/skill-cache/<version>/` using an isolated private staging directory and
`openspec init --tools dsh --scope project`. It SHALL validate and publish them atomically, serve
them as bundled-rank catalog entries, refresh on selection changes, keep the previous catalog on
failure, and never write user or project skill files.

#### Scenario: First materialization

- **WHEN** a selected managed CLI version has no cached skill catalog
- **THEN** the plugin runs the selected executable with isolated HOME in a private staging directory,
  validates all six skills, publishes the cache, and lists all six candidates

#### Scenario: Runtime update refreshes skills

- **WHEN** the runtime selection changes to a newer CLI version
- **THEN** the plugin materializes the new version's skills and serves that version's descriptions
  and bodies

#### Scenario: Cached catalog is reusable

- **WHEN** the plugin starts with a valid cached catalog for the selected version
- **THEN** the six skills are listed without running the CLI again

#### Scenario: Failed refresh preserves usable skills

- **WHEN** skill materialization fails or times out
- **THEN** the plugin logs the failure and continues serving the previous catalog

### Requirement: Delivery guidance addendum

The bundle SHALL ship `assets/guidance/delivery-guidance.md` outside vendored upstream skill assets
and append it to the loaded bodies of the materialized `openspec-propose`,
`openspec-update-change`, and `openspec-apply-change` skills before the adapter note. The asset
SHALL own the complete plugin execution policy, contain no Workflows reference, be listed in the
manifest, and stay within 10,240 UTF-8 bytes. It SHALL require the PR branch-freshness and
mergeability rule below.

#### Scenario: Three skills load the delivery guidance

- **WHEN** the model or user loads `openspec-propose`, `openspec-update-change` or
  `openspec-apply-change`
- **THEN** the loaded body starts with the materialized upstream body, then the delivery guidance,
  and ends with the adapter note

#### Scenario: Other skills stay separate

- **WHEN** the model loads `openspec-explore`, `openspec-sync-specs` or `openspec-archive-change`
- **THEN** its body contains no delivery guidance

#### Scenario: Idle prompt stays clean

- **WHEN** the skill catalog is listed or the idle prompt is assembled
- **THEN** neither contains the delivery guidance body

#### Scenario: Runtime update does not stale guidance

- **WHEN** the managed CLI version updates and a skill body is reloaded
- **THEN** the guidance body is the current plugin asset and is appended to the new upstream body

#### Scenario: Delivery guidance budget

- **WHEN** the delivery guidance asset is measured
- **THEN** it is at most 10,240 UTF-8 bytes and contains no Workflows instruction

#### Scenario: PR branch freshness rule

- **WHEN** the delivery guidance is read
- **THEN** it requires fetching the target branch, merging or rebasing it, resolving conflicts,
  rerunning required checks when code or the base changed, and verifying the PR is mergeable with no
  merge conflicts
- **AND** it requires the final tasks serial group of future changes to include that update and
  mergeability check

### Requirement: Plugin settings rulebook with plugin-managed workflows

The plugin SHALL expose a read-only rulebook on its DSH Plugins row configuration page for setup and
direct-bundle installations. It SHALL show the plugin-owned rules for Explore, Propose, Apply, and
Archive, the exact managed Explore block, synchronization policy, and current runtime values. Reads
and retries MUST require no live session, cause no side effects, and report missing or unavailable
data.

#### Scenario: Settings available for both installation forms

- **WHEN** the user opens the OpenSpec row's configure page through either supported bundle
- **THEN** `plugins.row.config` renders the rulebook for `@dsh-studio/setup#dsh-studio-openspec` and
  `@dsh-studio/plugin-openspec#dsh-studio-openspec`
- **AND** it reads `/api/plugins/dsh-studio-openspec/rules` without requiring a live session

#### Scenario: Explore exact block and scope

- **WHEN** the rulebook displays Explore
- **THEN** it identifies `openspec-explore`, `custom=true`, source `managed project context`, and the
  exact managed block including its markers and `policy-revision: 1`
- **AND** it identifies the literal `/openspec-explore ` draft and the existing-project scope

#### Scenario: Propose shows delivery guidance

- **WHEN** the rulebook displays Propose
- **THEN** it identifies `openspec-propose`, `custom=true`, the literal `/openspec-propose ` draft,
  and the plugin-owned delivery guidance including the PR branch-freshness and mergeability rule

#### Scenario: Apply shows delivery guidance

- **WHEN** the rulebook displays Apply
- **THEN** it identifies `openspec-apply-change`, `custom=true`, the literal
  `/openspec-apply-change <name>` draft, and the plugin-owned delivery guidance including the PR
  branch-freshness and mergeability rule

#### Scenario: Archive remains official-only with retained safeguards

- **WHEN** the rulebook displays Archive
- **THEN** it identifies `openspec-archive-change`, `custom=false`, source `none`, no draft, and the
  retained completion and user-click safeguards

#### Scenario: Synchronization policy is visible

- **WHEN** the rulebook data is available
- **THEN** it shows policy revision 1 and the optional Host `agent/pre-step` synchronization hook before `next()`
- **AND** it shows the five-second timeout, five-minute success recheck, and 30-second failure backoff

#### Scenario: Runtime summary is observational

- **WHEN** the rulebook displays current runtime state
- **THEN** it shows phase, selected executable, version, source, private cache path, `autoInstall`, `updateIntervalHours`, exposure, and `lastError`
- **AND** it offers no runtime configuration editing and does not acquire or refresh the runtime

#### Scenario: Reading and retrying have no triggers

- **WHEN** the user opens or retries the settings page, or the rules route is read directly
- **THEN** the operation requires no live session and does not read or write project configuration, edit rules, install or update skills or runtime, or trigger context synchronization
- **AND** it neither inserts nor submits composer drafts, executes Archive, nor adds model prompt text

#### Scenario: Rulebook data is missing or unavailable

- **WHEN** the rules route or required rulebook data is missing or unavailable
- **THEN** the page shows an explicit error with Retry rather than an empty rulebook or a claim that no custom instructions exist
- **AND** Retry repeats only the read-only request without runtime acquisition, refresh, setup, or synchronization
