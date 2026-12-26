## REMOVED Requirements

### Requirement: Profile-global core skill set

**Reason**: The six-skill bundled provider is removed.
**Migration**: Use upstream-installed workflow skills and the replacement `dsh-openspec-explore` skill.

#### Scenario: Replacement package mounts

- **WHEN** the rebuilt plugin mounts
- **THEN** it does not register the former six-skill set

### Requirement: Local skill precedence

**Reason**: The old packaged names no longer define this capability.
**Migration**: Preserve user/project files; replacement Explore uses a distinct name and normal host precedence.

#### Scenario: Existing local upstream skill

- **WHEN** a user or project contains an `openspec-*` skill
- **THEN** migration leaves it intact without installing the former packaged competitor

### Requirement: Immutable OpenSpec release pin

**Reason**: Vendored upstream skill assets and their release lock are removed.
**Migration**: The runtime follows `openspec-runtime`; upstream skills are managed explicitly outside this provider.

#### Scenario: Package inspected

- **WHEN** the rebuilt package is inspected
- **THEN** it contains no former upstream skill provenance lock

### Requirement: Reproducible generated assets

**Reason**: The old generated upstream skill set no longer ships.
**Migration**: Remove its asset-hash validation while retaining normal build and setup generation checks.

#### Scenario: Repository validation

- **WHEN** repository validation runs
- **THEN** it does not require the removed six-skill assets or their hashes

### Requirement: Adapter note at the point of use

**Reason**: The pinned six-skill adapter assembly is removed.
**Migration**: Runtime diagnostics and replacement Explore guidance describe the selected executable and explicit upstream setup.

#### Scenario: Replacement skill loaded

- **WHEN** `dsh-openspec-explore` is loaded
- **THEN** it contains no former pinned npm-install adapter note

### Requirement: External CLI is a prerequisite, never installed

**Reason**: Official standalone CLI installation into a private plugin-managed cache becomes a plugin responsibility.
**Migration**: Use the private-cache installation, DSH child-process exposure, update, opt-out, and override contract in `openspec-runtime`; existing global installations and persistent PATH remain unchanged.

#### Scenario: CLI absent

- **WHEN** automatic runtime management is enabled and no managed executable exists
- **THEN** runtime installation follows the replacement capability

### Requirement: Project-local spec root model

**Reason**: The removed six-skill presentation no longer prescribes initialization.
**Migration**: Keep panel workspace isolation under `openspec-panel`; perform upstream initialization explicitly under `openspec-runtime`.

#### Scenario: Fresh workspace

- **WHEN** runtime management starts in a workspace without OpenSpec
- **THEN** it creates no project root or project skills

### Requirement: Stale generated project copies

**Reason**: Migration must not direct blanket removal of user-owned skills.
**Migration**: Preserve existing copies and distinguish upstream names from `dsh-openspec-explore`.

#### Scenario: Legacy copies found

- **WHEN** migration finds project or global `openspec-*` directories
- **THEN** it reports relevant conflicts without deleting them or requiring blanket cleanup

### Requirement: Release-pinned update contract

**Reason**: CLI freshness no longer depends on a repository release of vendored skills.
**Migration**: Runtime updates follow `openspec-runtime`; plugin-authored Explore changes follow normal repository releases.

#### Scenario: New upstream CLI release

- **WHEN** a new complete stable CLI release is available
- **THEN** runtime management can adopt it without regenerating the former skill assets

### Requirement: Task-lane guidance addendum

**Reason**: The old task-workflow customization is removed.
**Migration**: Use upstream workflows and independently applicable repository guidance.

#### Scenario: Upstream task skill loaded

- **WHEN** an upstream Propose, Update, or Apply skill is loaded
- **THEN** this plugin appends no former task-lane addendum

### Requirement: Explore handoff guidance is scoped to the loaded skill

**Reason**: The upstream-body addendum mechanism is replaced.
**Migration**: Load the standalone plugin-owned `dsh-openspec-explore` policy.

#### Scenario: Replacement Explore invoked

- **WHEN** the replacement skill loads
- **THEN** it does not assemble a vendored body followed by the former handoff asset

### Requirement: Pinned updates preserve the explore handoff asset

**Reason**: Both the pinned updater and the old handoff asset are removed.
**Migration**: Maintain the replacement skill as handwritten plugin source.

#### Scenario: Runtime refresh

- **WHEN** the CLI updates
- **THEN** it does not regenerate or modify replacement Explore instructions

### Requirement: Delegate the first substantive explore answer

**Reason**: The lead becomes a contributing author rather than only a delegation courier.
**Migration**: Use the two-model draft and lead-synthesis contract in `openspec-explore`.

#### Scenario: Substantive exploration

- **WHEN** the replacement workflow receives a substantive request with collaboration active
- **THEN** both Codex and the lead contribute under the new capability

### Requirement: Explore evidence packs contain only sourced material

**Reason**: Evidence requirements move to the replacement capability.
**Migration**: Apply `openspec-explore` sourced-evidence and read-only handoff requirements.

#### Scenario: Replacement handoff

- **WHEN** the lead prepares a Codex assignment
- **THEN** the new capability governs facts, constraints, questions, and attributed prior context

### Requirement: Attribute explore answers to their author

**Reason**: Attribution moves into the replacement collaboration contract.
**Migration**: Preserve Codex attribution and distinguish the lead's synthesized proposal under `openspec-explore`.

#### Scenario: Both contributions returned

- **WHEN** the lead delivers a replacement Explore answer
- **THEN** the new capability governs the Codex quotation and separately identified synthesis

### Requirement: Continue substantive explore follow-ups with a fresh Codex call

**Reason**: Follow-up lifecycle and suspension move to the replacement skill.
**Migration**: Use fresh calls and the scoped session controls in `openspec-explore`.

#### Scenario: Substantive follow-up

- **WHEN** the user refines a replacement Explore investigation
- **THEN** the new capability governs whether and how a fresh Codex call is made

### Requirement: Redact secrets on every explore handoff message

**Reason**: The old addendum is removed; redaction remains required in the replacement.
**Migration**: Apply `openspec-explore` redaction to requests, evidence, and prior context.

#### Scenario: Secret in follow-up context

- **WHEN** a replacement handoff includes sensitive prior material
- **THEN** the new capability requires redaction before transmission

### Requirement: Final implementation-conformance task in packaged guidance

**Reason**: Packaged task-workflow addenda are removed from this plugin.
**Migration**: Follow independently applicable repository and workflow requirements; this change adds no replacement task wrapper.

#### Scenario: Task workflow invoked

- **WHEN** an upstream task workflow is invoked
- **THEN** the rebuilt plugin appends no former final-conformance-task instruction

### Requirement: Packaged conformance rule is portable

**Reason**: The task-lane asset and its embedded conformance rule are removed.
**Migration**: Keep conformance obligations in their independently owned repository or workflow policies.

#### Scenario: Package regenerated

- **WHEN** the setup package is regenerated
- **THEN** it contains no former task-lane asset carrying this rule
