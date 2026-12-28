# Spec Delta

## ADDED Requirements

### Requirement: Reviewer preferences and defaults

The OpenSpec plugin SHALL accept `reviewers.spec`, `reviewers.lane` and `reviewers.integration` in
its profile configuration. Each value MUST be `codex`, `claude` or `subagent`; a missing
`reviewers` object or field SHALL default to `codex`. An unknown value MUST fail configuration
validation rather than select another reviewer. Setup defaults SHALL explicitly select `codex` for
all three kinds.

#### Scenario: Existing profile has no reviewer config

- **WHEN** a profile mounts a plugin version with no `reviewers` object
- **THEN** the effective preferences for spec, lane and integration reviews are all `codex`

#### Scenario: Each review kind has its own preference

- **WHEN** configuration sets spec to `claude`, lane to `codex` and integration to `subagent`
- **THEN** each review kind resolves its own saved preference first

#### Scenario: Unknown reviewer ID is rejected

- **WHEN** configuration sets a review kind to a value other than `codex`, `claude` or `subagent`
- **THEN** configuration validation rejects it and the plugin does not silently select a different
  reviewer

#### Scenario: Fresh setup receives explicit Codex defaults

- **WHEN** the setup bundle installs the OpenSpec plugin row with its owner defaults
- **THEN** the row config names `codex` for spec, lane and integration review

### Requirement: Reviewer tool mapping and availability

The plugin SHALL map reviewer IDs to DSH tools: `codex` to `subagent_codex`, `claude` to
`subagent_claude_code` and `subagent` to `subagent`. Available reviewers MUST be those whose
reviewer tool is registered in the Host, or for the native `subagent` backend whose `spawn`
provider is registered when its tool is preset-scoped. Package presence, login state and
Agent-preset allowlists MUST NOT be reported as host availability. Selectable settings options
SHALL include only available reviewer IDs.

#### Scenario: Current profile without Claude

- **WHEN** the Host registers `subagent_codex` and the native Subagent `spawn` provider, but not
  `subagent_claude_code`
- **THEN** Codex and Subagent are available and Claude is not offered as a selectable option
- **AND** the plugin does not install or enable a Claude provider

#### Scenario: Registered reviewer is not logged in

- **WHEN** `subagent_codex` is registered in the Host but Codex authentication is incomplete
- **THEN** Codex remains listed as available in the profile
- **AND** a technical failure at review time is handled by the fallback rule, not by hiding Codex

#### Scenario: Tools service is unavailable

- **WHEN** the Host cannot read its tool registry for the settings view
- **THEN** the reviewer view reports an unavailable state with an error rather than an empty list
  that claims no reviewer exists

### Requirement: Effective reviewer resolution and fallback order

The resolver SHALL order candidates as the saved preference, then `codex`, `claude` and `subagent`,
without duplicates. The Host-effective reviewer MUST be the first registered candidate; a missing
preferred tool MUST NOT change the saved preference, and the Host view MUST NOT claim per-session
callability. A valid verdict, including findings, SHALL keep the reviewer; only unavailability or a
technical failure before a verdict permits another candidate.

#### Scenario: Default Codex is available

- **WHEN** spec and integration both prefer `codex` and `subagent_codex` is registered
- **THEN** both resolve to the Host-effective Codex tool

#### Scenario: External fallback precedes Subagent

- **WHEN** the preference is `codex`, Codex is unavailable and Claude is registered
- **THEN** the Host-effective reviewer is Claude
- **AND** when Claude is also unavailable, the Host-effective reviewer is Subagent

#### Scenario: Saved preference survives a temporary outage

- **WHEN** the saved preference is Claude, Claude is unavailable and Codex is registered
- **THEN** the Host-effective reviewer is Codex and the saved preference remains Claude
- **AND** resolving the fallback does not rewrite plugin configuration

#### Scenario: Native Subagent is available through its spawn provider

- **WHEN** no Codex or Claude reviewer tool is registered, the native `subagent` tool is
  preset-scoped, and the Host registers the `spawn` provider
- **THEN** Subagent is available and is the Host-effective reviewer when it is the first fallback
- **AND** Codex and Claude are not made available by a provider alone

#### Scenario: No reviewer backend is registered in the Host

- **WHEN** none of the three reviewer tools is registered and the native `spawn` provider is not
  registered
- **THEN** the Host view reports no Host-effective reviewer and the review cannot start
- **AND** when a review is attempted it remains incomplete with no PASS, and the lead does not
  review its own work as a substitute

#### Scenario: Host-effective tool is hidden in the session

- **WHEN** the Host registers `subagent_codex` but the current session preset hides it and every
  fallback tool as well
- **THEN** the Host view still reports Codex as Host-effective, without claiming it is callable
- **AND** the guidance reports the review incomplete with no PASS instead of treating the Host view
  as proof of a completed review

#### Scenario: Findings do not change the reviewer

- **WHEN** the configured reviewer returns blocking findings
- **THEN** the author repairs the cause and the same reviewer checks the repair round
- **AND** the agent does not switch to another reviewer to seek PASS

### Requirement: Reviewer secret redaction

The delivered reviewer guidance SHALL require credentials, tokens, keys and secret values to be
replaced with synthetic markers before every reviewer call, including Claude and Subagent calls,
fallback calls and repeated review rounds. It MUST require naming each redacted category without
exposing the value.

#### Scenario: Non-Codex reviewer receives a request

- **WHEN** work is assigned to Claude or Subagent for review
- **THEN** the outgoing prompt replaces every credential, token, key and secret value with a
  synthetic marker
- **AND** the agent names the redacted categories without repeating their values

#### Scenario: Fallback or repeated round carries changed inputs

- **WHEN** a fallback reviewer starts or a repaired round is sent to a reviewer
- **THEN** redaction is applied again to the changed inputs and prior findings
- **AND** no secret value appears in the outgoing request

### Requirement: Generated reviewer routing in delivered guidance

The plugin SHALL append a generated routing block to loaded `openspec-propose`,
`openspec-update-change` and `openspec-apply-change` bodies after the static guidance and before
the adapter note. It MUST name spec, lane and integration reviewers with concrete tools and
preferred/fallback order from current config, direct fallback on unavailability or technical
failure, disclose fallback, forbid self-review/PASS for incomplete review, and stay at most 2,048
UTF-8 bytes measured on the block alone.

#### Scenario: Default routing names the concrete tools

- **WHEN** all preferences are the default `codex` and a task skill is loaded
- **THEN** its generated block names `subagent_codex` for spec, lane and integration review
- **AND** the fallback order is `subagent_codex`, then `subagent_claude_code`, then `subagent`

#### Scenario: Custom preference changes the first tool

- **WHEN** the integration preference is `claude`
- **THEN** the generated integration order starts with Claude's tool and continues with Codex,
  then Subagent
- **AND** the saved preferences for spec and lane do not change

#### Scenario: Fallback is disclosed, not silently attributed

- **WHEN** the preferred reviewer is unavailable or fails technically and another reviewer completes
  the round
- **THEN** the guidance requires the result and review record to name the preferred reviewer, the
  actual reviewer and the reason for the fallback
- **AND** the completed work is not attributed to the reviewer that was not used

#### Scenario: No tool is callable in the session

- **WHEN** the preferred and fallback tools cannot be called in the current session
- **THEN** the guidance requires reporting the review as not completed rather than treating a
  lower-priority reviewer as a guaranteed substitute
- **AND** it forbids self-review and writing PASS

#### Scenario: Routing block stays bounded

- **WHEN** any combination of reviewer preferences is rendered
- **THEN** the generated routing block alone is at most 2,048 UTF-8 bytes before concatenation
- **AND** the static delivery guidance keeps its existing 10,240-byte limit

#### Scenario: Guidance applies only to the task skills

- **WHEN** `openspec-explore` or `openspec-archive-change` is loaded
- **THEN** it carries no generated reviewer-routing block
- **AND** the skill catalog descriptions and idle prompt do not carry the routing block

#### Scenario: A later load sees a preference change

- **WHEN** the reviewer preference changes and the skill is loaded again or a new session starts
- **THEN** the newly delivered body carries the new routing order
- **AND** an already loaded skill body in another conversation is not rewritten

### Requirement: Editable reviewer settings

The OpenSpec plugin's existing row configuration page SHALL provide editable Spec review, Lane
review and Integration review controls for both setup and direct-bundle installations. It SHALL use
the Host configuration form to save only changed reviewer fields, preserve unrelated configuration,
require an explicit save, and report saved or rejected outcomes. A saved unavailable preference
MUST remain visible as unavailable with its effective fallback shown.

#### Scenario: Reviewer controls show available choices

- **WHEN** the settings page loads with Codex and Subagent registered and no Claude
- **THEN** it shows three reviewer controls, each defaulting to Codex
- **AND** each selectable list contains Codex and Subagent but not Claude

#### Scenario: Saved unavailable preference stays visible

- **WHEN** the saved integration preference is Claude and Claude is currently unavailable
- **THEN** the page shows Claude as the saved but unavailable preference and shows the effective
  fallback separately
- **AND** loading the page or saving another reviewer field does not replace the saved Claude value

#### Scenario: Save writes only reviewer changes

- **WHEN** the user changes only the lane reviewer and saves
- **THEN** the Host configuration form writes the lane reviewer and preserves unrelated runtime
  options and the other reviewer preferences
- **AND** success is reported only after the Host accepts the write

#### Scenario: A stale write is rejected

- **WHEN** the configuration revision changes before the save is accepted
- **THEN** the page reports the conflict or rejection without overwriting the newer configuration
- **AND** the user can discard or retry from the current values

#### Scenario: Profile or form is not writable

- **WHEN** the profile is read-only or the Host provides no configuration form
- **THEN** the reviewer section is read-only with the reason
- **AND** the read-only rulebook remains available

### Requirement: Reviewer settings preserve read-only rulebook behavior

The settings page SHALL keep the read-only rulebook and runtime summary available independently of
reviewer availability. Reviewer reads MUST require no live session and MUST NOT acquire or refresh
the runtime, edit project configuration, trigger context synchronization, insert drafts or archive
a change. Missing or failed reviewer data SHALL show a retryable error, never an empty availability
claim.

#### Scenario: Reviewer availability fails

- **WHEN** the Host reports that reviewer availability cannot be read
- **THEN** the reviewer section shows an explicit error with Retry
- **AND** the rulebook and runtime summary still render from their own read

#### Scenario: Reading settings has no side effects

- **WHEN** the user opens or retries the OpenSpec settings page with reviewer configuration present
- **THEN** no project or profile file is written, no runtime is acquired or refreshed, and no
  panel draft or Archive action runs
- **AND** opening the page does not change any reviewer preference

#### Scenario: Settings work without a live session

- **WHEN** the Host reads the rulebook and reviewer availability with no live session
- **THEN** the read succeeds without requiring a session id or workspace
