# Spec Delta

## MODIFIED Requirements

### Requirement: Plugin settings rulebook with plugin-managed workflows

The plugin SHALL expose a read-only rulebook on its DSH Plugins row configuration page for setup and
direct-bundle installations. It SHALL show the plugin-owned rules for Explore, Propose, Update,
Apply, and Archive, the exact Explore guidance appended to the delivered skill, and current
runtime values. Reads and retries MUST require no live session, cause no side effects, and report
missing or unavailable data.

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
  `/openspec-apply-change <name>` draft, and the plugin-owned delivery guidance including the PR
  branch-freshness and mergeability rule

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
- **THEN** it identifies `openspec-archive-change`, `custom=false`, source `none`, no draft, and the
  retained completion and user-click safeguards

#### Scenario: Runtime summary is observational

- **WHEN** the rulebook displays current runtime state
- **THEN** it shows phase, selected executable, version, source, private cache path, `autoInstall`,
  `updateIntervalHours`, exposure, and `lastError`
- **AND** it offers no runtime configuration editing and does not acquire or refresh the runtime

#### Scenario: Reading and retrying have no triggers

- **WHEN** the user opens or retries the settings page, or the rules route is read directly
- **THEN** the operation requires no live session and does not read or write project configuration,
  edit rules, install or update skills or runtime
- **AND** it neither inserts nor submits composer drafts, executes Archive, nor adds model prompt
  text

#### Scenario: Rulebook data is missing or unavailable

- **WHEN** the rules route or required rulebook data is missing or unavailable
- **THEN** the page shows an explicit error with Retry rather than an empty rulebook or a claim that
  no custom instructions exist
- **AND** Retry repeats only the read-only request without runtime acquisition, refresh, or setup
