## MODIFIED Requirements

### Requirement: Release-pinned update contract

Moving to a newer OpenSpec version SHALL be an explicit repository release: regenerate the six core
skills and license from the new pin, rewrite the lock, regenerate the setup bundle, and publish a new
set version. The running plugin MUST NOT replace or extend its vendored upstream content; it MAY
append its adapter note and plugin-owned guidance to a loaded skill body at runtime.

#### Scenario: New upstream version

- **WHEN** a release pins a newer OpenSpec version
- **THEN** the market lists the new plugin version alongside previously published versions and all assets come from the new pin

#### Scenario: No self-update

- **WHEN** the plugin runs
- **THEN** it never fetches or writes replacement skill content

#### Scenario: Plugin-owned runtime additions

- **WHEN** a packaged skill is loaded
- **THEN** the plugin may append its adapter note and plugin-owned guidance to the loaded body while the vendored upstream files and the lock stay unchanged

## ADDED Requirements

### Requirement: Explore handoff guidance is scoped to the loaded skill

The bundle SHALL append plugin-owned explore-handoff guidance only to the loaded `openspec-explore` body, after the vendored body and before the adapter note. Other packaged skills, catalog descriptions, and the idle prompt MUST NOT carry this guidance.

#### Scenario: Explore loads with the adapter note last

- **WHEN** the model or a user loads the packaged `openspec-explore` skill
- **THEN** the loaded text starts with the frontmatter-stripped vendored body, followed by the explore-handoff guidance, and ends with the adapter note

#### Scenario: Other skills and idle surfaces exclude the addendum

- **WHEN** another packaged skill is loaded, the skill catalog is listed, or the idle prompt is assembled
- **THEN** the resulting text contains no explore-handoff guidance

### Requirement: Pinned updates preserve the explore handoff asset

The bundle SHALL ship the guidance as `assets/guidance/explore-handoff.md`, outside `assets/openspec`, so a pinned upstream update preserves the plugin-owned asset.

#### Scenario: Refreshing the upstream pin

- **WHEN** a pinned update regenerates the vendored OpenSpec assets and lock
- **THEN** the packaged explore-handoff asset retains its contents at `assets/guidance/explore-handoff.md`

### Requirement: Delegate the first substantive explore answer

Unless the user has suspended delegation, the addendum SHALL direct the selected model to gather evidence and start `codex_subagent` for the first substantive answer, passing the user’s request verbatim in its original language subject to secret redaction, together with the evidence pack. It SHALL request a read-only chat answer in the user’s language. For this handoff it SHALL override “The Stance” and “Planning a Change” and preserve every other explore guardrail.

#### Scenario: A user asks for a preliminary solution

- **WHEN** a user asks explore how a change could work and has not suspended delegation
- **THEN** the selected model gathers evidence and sends the request and pack to Codex before offering a solution
- **AND** the deliverable is a chat answer in the user’s language, and neither model implements the change

#### Scenario: A pure fact lookup can be answered directly

- **WHEN** the user asks only for a fact that can be checked in the workspace
- **THEN** the selected model may answer directly without starting a Codex child

### Requirement: Explore evidence packs contain only sourced material

The addendum SHALL require three sections in the pack. `Facts` MUST contain one claim per line, anchored to `path:line-line`, a command with its observable output, or a quote. Each `Constraints` entry MUST name its source. `Open questions` MUST contain questions only. The pack MUST exclude analysis, recommendations, preferences, rankings, option comparisons, proposed designs, and claims that cannot be rechecked from the workspace.

#### Scenario: Evidence leaves a design choice unresolved

- **WHEN** workspace evidence establishes the current behavior and the user has left a design choice open
- **THEN** the pack records the behavior with its anchor, lists any constraints with their sources, and expresses the unresolved choice as a question without suggesting or ranking answers

### Requirement: Attribute explore answers to their author

The addendum SHALL direct the selected model to present the returned Codex answer verbatim beneath one line naming Codex. If Codex fails or returns no usable answer, the addendum itself SHALL direct the selected model to report the failure and give its own answer in the user’s language, including when `alwaysOn: false`. It MUST forbid attributing fallback work to Codex.

#### Scenario: Codex returns a usable answer

- **WHEN** the Codex child returns its final answer
- **THEN** the user sees one line naming Codex followed by the exact returned text

#### Scenario: The selected model supplies a fallback answer

- **WHEN** the child returns no usable answer
- **THEN** the selected model reports the failure, identifies the answer it gives as its own, and gives no Codex attribution

#### Scenario: Codex fails with the always-on section disabled

- **GIVEN** `alwaysOn: false` and the explore addendum is loaded
- **WHEN** the Codex child fails
- **THEN** the selected model reports the failure in one line and gives its own answer in the user’s language without attributing it to Codex

### Requirement: Continue substantive explore follow-ups in the same child

Unless the user has suspended delegation, the addendum SHALL direct the selected model to use `send_message` with the same Codex child for a substantive follow-up to a delegated answer. After `stop change delegation` or `normal mode`, it SHALL direct the selected model to answer for the rest of the session without calling `codex_subagent` or `send_message`.

#### Scenario: The user asks Codex to revise its answer

- **WHEN** the user supplies a new constraint and asks how it changes the preliminary solution without suspending delegation
- **THEN** the selected model sends the follow-up through `send_message` to the child that produced the answer

#### Scenario: The user suspends delegation after the first Codex answer

- **GIVEN** Codex has returned the first substantive answer
- **WHEN** the user says `stop change delegation` or `normal mode` and then asks a substantive follow-up
- **THEN** the selected model gives its own answer without sending the follow-up to the existing child or starting another child

### Requirement: Redact secrets on every explore handoff message

The addendum SHALL require redaction before every message to the Codex child, including the initial `codex_subagent` prompt and every `send_message` follow-up. The selected model MUST replace credentials, tokens, keys, and secret values with synthetic markers wherever they occur in the outgoing message and identify each redaction to the user without revealing the value.

#### Scenario: A token first appears in a follow-up

- **GIVEN** the initial handoff contained no token
- **WHEN** the user includes an API token for the first time in a substantive follow-up and delegation has not been suspended
- **THEN** the `send_message` sent to the same child contains a synthetic marker in place of every occurrence of the token and otherwise preserves the user’s wording
- **AND** the selected model tells the user that it redacted the API token without repeating its value
