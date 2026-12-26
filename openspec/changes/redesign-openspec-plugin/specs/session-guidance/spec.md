## MODIFIED Requirements

### Requirement: Bounded prompt cost

Each always-on contribution SHALL NOT exceed the estimated-token budget documented for it: the
working-principles contract is bounded at 1575 estimated tokens, the RTK rule at 300, and the
answer-page trigger at 150. One estimated token is one quarter
of the packaged text's UTF-8 byte count. Repository validation MUST fail when a contribution exceeds
its budget, reporting the owning plugin and the measured size, so a later edit cannot silently raise
the cost of every session.

#### Scenario: Within budget

- **WHEN** repository validation reads each packaged always-on contribution
- **THEN** it passes, and the plugin documentation states the measured size of each contribution

#### Scenario: Over budget

- **WHEN** an edit grows an always-on contribution past its documented budget
- **THEN** validation fails and reports the owning plugin and the measured size

## REMOVED Requirements

### Requirement: Change-delegation section

**Reason**: The OpenSpec always-on delegation section and its configuration are removed.
**Migration**: Invoke replacement Explore for scoped collaboration; leave unrelated session guidance unchanged.

#### Scenario: Session starts

- **WHEN** the rebuilt OpenSpec plugin is active
- **THEN** the prompt contains no `dsh-studio:change-delegation` section

### Requirement: Credential redaction

**Reason**: This requirement belongs to the removed section.
**Migration**: Explore handoffs follow the explicit redaction contract in `openspec-explore`.

#### Scenario: Replacement Explore handoff

- **WHEN** a Codex assignment contains sensitive material
- **THEN** the replacement capability governs redaction without loading the removed section

### Requirement: Change-delegation prompt contract

**Reason**: General change-artifact delegation is removed.
**Migration**: Use the replacement Explore handoff for research and independently installed upstream workflows for later stages.

#### Scenario: Artifact workflow

- **WHEN** the user enters an upstream artifact-authoring workflow
- **THEN** this plugin injects no former always-on Codex delegation contract

### Requirement: Facts-only authorship

**Reason**: The lead must contribute to the replacement Explore draft.
**Migration**: Keep evidence packs facts-only while allowing attributed lead analysis and synthesis under `openspec-explore`.

#### Scenario: Lead synthesizes a draft

- **WHEN** Codex returns a contribution
- **THEN** the lead can evaluate and refine it under the replacement capability rather than acting only as a verbatim artifact writer

### Requirement: Delegation fallback

**Reason**: The removed always-on section no longer owns fallback for all change work.
**Migration**: Use the scoped fallback in `openspec-explore`; other workflows retain their own failure handling.

#### Scenario: Explore route fails

- **WHEN** Codex cannot return a usable Explore contribution
- **THEN** the replacement capability governs the lead-authored fallback and attribution

### Requirement: External review boundary

**Reason**: Review policy must not depend on the removed OpenSpec delegation section.
**Migration**: Preserve independently specified workflows review, working-principles dispatch, and panel archive safeguards.

#### Scenario: Review or archive remains guarded

- **WHEN** a review or archive operation requires an independently defined gate
- **THEN** removal of this section does not waive that gate or authorize self-approval

### Requirement: Change-delegation model stays configuration

**Reason**: The old section no longer selects or describes a delegation route.
**Migration**: Replacement Explore uses native Codex route configuration without embedding a model name.

#### Scenario: Codex model configuration changes

- **WHEN** the native route's configured model changes
- **THEN** replacement Explore uses that configuration without restoring the removed section
