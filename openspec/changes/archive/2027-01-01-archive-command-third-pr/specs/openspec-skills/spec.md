# Spec Delta

## MODIFIED Requirements

### Requirement: Delivery guidance addendum

The bundle SHALL ship `assets/guidance/delivery-guidance.md` outside vendored upstream skill assets
and append it to loaded `openspec-propose`, `openspec-update-change` and `openspec-apply-change`
bodies before the adapter note. It SHALL contain no Workflows reference, be listed in the manifest,
and stay within 11,264 UTF-8 bytes.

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
- **THEN** it is at most 11,264 UTF-8 bytes and contains no Workflows instruction

#### Scenario: PR branch freshness rule

- **WHEN** the delivery guidance is read
- **THEN** it requires fetching the target branch, merging or rebasing it, resolving conflicts,
  rerunning required checks when code or the base changed, and verifying the PR is mergeable with no
  merge conflicts
- **AND** it requires the final tasks serial group of future changes to include that update and
  mergeability check

### Requirement: Plugin settings rulebook with plugin-managed workflows

The plugin SHALL expose a read-only rulebook on its DSH Plugins row configuration page for setup and
direct-bundle installations. It SHALL show plugin-owned rules for Explore, Propose, Update, Apply,
and Archive, the exact Explore, update-polish and archive guidance appended to delivered skills, and
current runtime values. Reads and retries MUST require no live session, cause no side effects, and
report missing or unavailable data.

#### Scenario: Settings available for both installation forms

- **WHEN** the user opens the OpenSpec row's configure page through either supported bundle
- **THEN** `plugins.row.config` renders the rulebook for `@dsh-studio/setup#dsh-studio-openspec` and
  `@dsh-studio/plugin-openspec#dsh-studio-openspec`
- **AND** it reads `/api/plugins/dsh-studio-openspec/rules` without requiring a live session

#### Scenario: Explore delivered guidance and scope

- **WHEN** the rulebook displays Explore
- **THEN** it identifies `openspec-explore`, `custom=true`, and the complete Explore collaboration
  guidance appended at load time
- **AND** it identifies the literal `/openspec-explore ` draft and that cached and workspace files
  are never modified

#### Scenario: Propose shows delivery guidance

- **WHEN** the rulebook displays Propose
- **THEN** it identifies `openspec-propose`, `custom=true`, the literal `/openspec-propose ` draft,
  and the plugin-owned delivery guidance including the PR branch-freshness and mergeability rule

#### Scenario: Apply shows delivery guidance

- **WHEN** the rulebook displays Apply
- **THEN** it identifies `openspec-apply-change`, `custom=true`, the literal
  `/openspec-apply-change <name>` draft, and the plugin-owned delivery guidance including the
  three-PR completion flow

#### Scenario: Update shows polish rules and command

- **WHEN** the rulebook displays Update
- **THEN** it identifies `openspec-update-change`, `custom=true`, the literal
  `/openspec-update-change <name>` command, and the plugin-owned delivery guidance, generated
  reviewer routing and update-polish procedure
- **AND** it explains that the audit checklist comes from the current loaded customizations,
  accepted-spec targets map to the related active change without editing accepted specs, and
  polish is plan-only with execution work handed to Apply
- **AND** it states that no panel button inserts the command

#### Scenario: Archive remains official-only with retained safeguards

- **WHEN** the rulebook displays Archive
- **THEN** it identifies `openspec-archive-change`, `custom=true`, the literal
  `/openspec-archive-change <name>` draft, and the plugin-owned archive completion guidance
- **AND** it explains preflight, sync, evidence-backed task closure, archive PR creation and
  owner-only merge

#### Scenario: Runtime summary is observational

- **WHEN** the rulebook displays current runtime state
- **THEN** it shows phase, selected executable, version, source, private cache path, `autoInstall`, `updateIntervalHours`, exposure, and `lastError`
- **AND** it offers no runtime configuration editing and does not acquire or refresh the runtime

#### Scenario: Reading and retrying have no triggers

- **WHEN** the user opens or retries the settings page, or the rules route is read directly
- **THEN** the operation requires no live session and does not read or write project configuration, edit rules, install or update skills or runtime
- **AND** it neither inserts nor submits composer drafts, executes Archive, nor adds model prompt text

#### Scenario: Rulebook data is missing or unavailable

- **WHEN** the rules route or required rulebook data is missing or unavailable
- **THEN** the page shows an explicit error with Retry rather than an empty rulebook or a claim that no custom instructions exist
- **AND** Retry repeats only the read-only request without runtime acquisition, refresh, or setup

## ADDED Requirements

### Requirement: Archive completion guidance asset

The bundle SHALL ship `assets/guidance/archive-guidance.md` outside vendored upstream skill assets
and append it only to the loaded `openspec-archive-change` body before the adapter note. It SHALL
own the plugin archive completion procedure, contain no Workflows reference or reviewer-routing
block, be listed in the manifest, and stay within 4,096 UTF-8 bytes.

#### Scenario: Archive skill loads archive guidance

- **WHEN** the model or user loads `openspec-archive-change`
- **THEN** the loaded body starts with the materialized upstream body, then the archive guidance,
  and ends with the adapter note
- **AND** it contains neither the delivery guidance body nor a reviewer-routing block

#### Scenario: Archive guidance owns completion rules

- **WHEN** the archive guidance is read
- **THEN** it defines the owner command confirmation, merge and release verification, evidence-based
  task closure, spec sync, archive move, final delivery facts, archive PR creation, owner-only
  merge, idempotent retry and stop conditions on gaps

#### Scenario: Archive guidance budget

- **WHEN** the archive guidance asset is measured
- **THEN** it is at most 4,096 UTF-8 bytes, uses LF endings and contains no reviewer-routing block

#### Scenario: Archive guidance stays out of other skills

- **WHEN** `openspec-propose`, `openspec-update-change`, `openspec-apply-change`, `openspec-explore`
  or `openspec-sync-specs` is loaded
- **THEN** its body contains no archive guidance

## REMOVED Requirements

### Requirement: Plugin settings rulebook

**Reason**: Superseded duplicate that still describes Propose and Apply as official-only and
Archive as the only panel-initiated project write, contradicting the current plugin-managed
workflows and this change.

**Migration**: Use `Plugin settings rulebook with plugin-managed workflows`, which owns the
read-only rulebook behavior, Explore guidance, delivery guidance and the new Archive completion
guidance.
