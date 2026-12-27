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

**Reason**: The OpenSpec always-on delegation section, root guidance prompt loading, and associated configuration are removed.
**Migration**: Reuse official Explore with conditional managed project context under `openspec-skills`; preserve unrelated session guidance.

#### Scenario: Session starts

- **WHEN** the rebuilt OpenSpec plugin is active
- **THEN** it registers no `dsh-studio:change-delegation` section or replacement OpenSpec section
- **AND** it does not load root guidance into the prompt

### Requirement: Credential redaction

**Reason**: This requirement belongs to the removed always-on section.
**Migration**: Preserve Explore handoff redaction through the conditional project-context contract in `openspec-skills`.

#### Scenario: Explore handoff

- **WHEN** an Explore assignment includes sensitive material
- **THEN** managed Explore context requires redaction without loading the removed section

### Requirement: Change-delegation prompt contract

**Reason**: General always-on delegation of change-artifact work is removed.
**Migration**: Use official workflows and conditional Explore context without introducing another skill, provider, alias, or prompt section.

#### Scenario: Artifact workflow

- **WHEN** the user enters an official artifact-authoring workflow
- **THEN** this plugin injects no former always-on Codex delegation contract
- **AND** the project context's Explore-only wording does not activate that contract for the other workflow

### Requirement: Facts-only authorship

**Reason**: The old facts-only pack and courier-only authorship contract is obsolete.
**Migration**: Use independent Explore drafts and attributed, evidence-based merging.

#### Scenario: Lead synthesizes a draft

- **WHEN** a substantive Explore investigation begins
- **THEN** the current DSH model and Codex independently investigate and produce two independent drafts
- **AND** the lead receives the user's original task verbatim after redaction, with only minimal user-visible context, without pre-gathered facts or the lead's draft
- **AND** only after both drafts exist, the lead evaluates their evidence and merges the best ideas into a lead-owned proposal with attribution

### Requirement: Delegation fallback

**Reason**: The removed always-on section no longer owns fallback for general change work.
**Migration**: Use the Explore-scoped fallback in managed context; other workflows retain their own failure handling.

#### Scenario: Explore route fails

- **WHEN** Codex cannot return a usable Explore contribution
- **THEN** managed context governs a disclosed lead-authored fallback without fabricated Codex attribution

### Requirement: External review boundary

**Reason**: Review policy must not depend on the removed OpenSpec delegation section.
**Migration**: Preserve independently specified workflows review, working-principles review dispatch, and panel Archive safeguards.

#### Scenario: Independent review or archive gate

- **WHEN** a review or archive operation requires an independently defined gate
- **THEN** removal of the section does not waive that gate or authorize self-approval

### Requirement: Change-delegation model stays configuration

**Reason**: The removed section no longer selects or describes a delegation route.
**Migration**: Explore context uses the configured native Codex route without embedding a model name.

#### Scenario: Codex configuration changes

- **WHEN** the native Codex route's configured model changes
- **THEN** subsequent Explore collaboration uses that configuration
- **AND** no removed section is restored
