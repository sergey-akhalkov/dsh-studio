# Spec Delta

## ADDED Requirements

### Requirement: Lead-owned Explore visual report

The Explore addendum SHALL direct the lead to produce one self-contained HTML report with `answer-me-with-html` by default for each substantive investigation. It SHALL distinguish findings, proposals, and open questions. Explicit page or visual explanation requests take precedence over automatic exclusions. Without such a request, fact lookups, minor clarifications that leave the proposal unchanged, and suspended pages MUST stay text-only. Plain-text-only requests MUST stay in chat.

#### Scenario: Substantive investigation receives a visual report

- **GIVEN** a compatible answer-page skill is available and answer pages have not been suspended
- **WHEN** the user asks how a proposed change could work without explicitly requesting HTML
- **THEN** the lead agent produces one HTML report summarizing the investigation in the user's language
- **AND** the report distinguishes established facts from the lead agent's interpretation and proposed design

#### Scenario: The lead agent answers without Codex

- **GIVEN** delegation is suspended or Codex returns no usable answer
- **WHEN** the lead agent provides its own substantive Explore answer and answer pages remain enabled
- **THEN** the same visual report policy applies without attributing the report or the answer to Codex

#### Scenario: A simple exchange stays in chat

- **GIVEN** the user has not explicitly requested a page or visual explanation
- **WHEN** the user requests a single verifiable fact or a minor clarification that leaves the proposal unchanged
- **THEN** the lead agent answers in text without creating or updating a report

#### Scenario: A minor clarification matches an automatic page trigger

- **GIVEN** an Explore investigation already has a report and the automatic answer-page trigger is active
- **WHEN** the user asks the lead agent to repeat the previously proposed sequence of state transitions without changing the proposal or explicitly requesting a page or visual explanation
- **THEN** the lead agent answers in text even though the explanation matches the ordinary flow or state-machine trigger
- **AND** it neither creates a report nor updates the existing report

#### Scenario: The user explicitly requests HTML for a minor clarification

- **GIVEN** an Explore investigation already has a report and a compatible answer-page skill is available
- **WHEN** the user explicitly asks for an HTML explanation of the previously proposed sequence of state transitions without changing the proposal
- **THEN** the lead agent renders the requested clarification at the existing report path
- **AND** it repeats the applicable verification checks and presents the updated report without creating a second report

#### Scenario: The user requests plain text

- **WHEN** the user explicitly requests a plain-text-only answer to a substantive Explore question
- **THEN** the lead agent answers in text without creating or updating a report

#### Scenario: Answer pages are suspended

- **GIVEN** the user has said "stop answer pages" during the session
- **WHEN** the user continues a substantive Explore investigation without explicitly requesting a page or visual explanation
- **THEN** the lead agent provides the chat answer without automatically creating or updating a report

### Requirement: Explore report availability and fallback

The Explore addendum SHALL preserve project and user skill precedence and require a compatible offline adapter policy before any report write. If a requested or eligible report cannot be produced because `answer-me-with-html` is missing, its resolved instructions lack that policy, or rendering fails after permitted retries, the lead MUST preserve the chat answer, state that no report was produced, and omit missing or stale report links and presentation cards.

#### Scenario: A report cannot be produced

- **GIVEN** a report is explicitly requested or qualifies for automatic rendering
- **WHEN** the answer-page skill is unavailable or rendering fails after the permitted retries
- **THEN** the lead agent preserves the chat answer and states that no report was produced
- **AND** it does not present a missing or stale report as the result of the investigation

#### Scenario: A local skill overrides the packaged adapter

- **GIVEN** a project or user skill named `answer-me-with-html` takes precedence over the packaged skill
- **AND** the resolved skill lacks a compatible policy for offline rendering, workspace-confined writes, and bounded Explore prototypes
- **WHEN** an Explore report is explicitly requested or qualifies for automatic rendering
- **THEN** the lead agent respects the local skill's precedence and performs no report writes or rendering
- **AND** it preserves the chat answer, states that no report was produced, and presents no report link or card

#### Scenario: A previous report exists when the adapter becomes unavailable

- **GIVEN** an Explore investigation already has a report
- **WHEN** a material refinement or explicit page request requires an update and the resolved answer-page skill lacks a compatible offline adapter policy
- **THEN** the lead agent leaves the existing report unchanged and provides the updated answer in chat
- **AND** it states that no report was produced for the follow-up and does not present the previous report as current

### Requirement: Material refinements update the existing Explore report

When a substantive follow-up changes the proposal and remains eligible for a report, or the user explicitly requests a page for the same investigation, the lead agent SHALL reuse the existing report path and repeat the applicable verification checks. It MUST preserve delegation and report availability rules. Automatic updates remain subject to answer-page suspension.

#### Scenario: A new constraint changes the proposal

- **GIVEN** an Explore investigation already has a report, a compatible answer-page skill is available, and delegation and answer pages remain active
- **WHEN** the user supplies a constraint that changes the proposed interaction without requesting plain text only
- **THEN** the lead agent continues the discussion with the same Codex child
- **AND** it updates the report and its affected prototype states at the existing path
- **AND** it verifies the revised report before describing the changes as verified

#### Scenario: A separate investigation starts

- **GIVEN** a report exists for an earlier investigation
- **WHEN** the user starts a different substantive investigation that qualifies for a report
- **THEN** the lead agent creates a separate report without overwriting the earlier investigation

### Requirement: Explore report writes are confined to temporary answer artifacts

The Explore addendum SHALL permit the lead agent to write only the report draft, rendered HTML, and renderer state under `<workspace>/.tmp/answers/` without separate confirmation. This exception MUST NOT authorize implementation, project edits, installation, or writes by the Codex child. All other Explore write restrictions SHALL remain in force.

#### Scenario: The lead agent prepares a report

- **GIVEN** a compatible offline adapter policy is available
- **WHEN** an Explore report is explicitly requested or qualifies for automatic rendering
- **THEN** the lead agent can create the temporary report artifacts without requesting separate permission to capture a change
- **AND** all report-related writes remain under the workspace `.tmp/answers/` directory

#### Scenario: A prototype depicts a proposed feature

- **WHEN** the lead agent prepares a prototype for a feature that does not yet exist
- **THEN** project source files, configuration, application data, and OpenSpec change artifacts remain unchanged by report preparation
- **AND** neither agent implements the proposed feature or installs dependencies

#### Scenario: The Codex child returns research

- **WHEN** the lead agent delegates an Explore investigation that will receive a visual report
- **THEN** the Codex child returns text only and writes no files, including temporary answer artifacts

### Requirement: Explore prototypes demonstrate relevant user-visible behavior

The lead agent SHALL include a clearly labelled illustrative prototype when it helps the user evaluate a proposed interface, interaction, state transition, or visible outcome. The prototype MUST reflect the current project's visual design and interaction patterns, use synthetic data, and demonstrate a hardcoded scenario through manually navigable steps with animated transitions, subject to the verification fallback.

#### Scenario: A new interface is proposed

- **GIVEN** the project contains an existing interface with identifiable visual conventions and interactive verification succeeds
- **WHEN** the investigation proposes a new user-facing feature
- **THEN** the report includes a prototype that follows the project's existing layout, controls, typography, and colors
- **AND** the user can advance through the proposed interaction, inspect its outcome, and return to an earlier state
- **AND** transitions between demonstrated states are animated

#### Scenario: A background operation has a visible outcome

- **WHEN** a proposed background operation changes the status or result visible to the user
- **THEN** the prototype demonstrates the relevant initial, intermediate, and resulting states without executing the operation

#### Scenario: An internal change has no user-visible interaction

- **WHEN** an investigation concerns architecture, refactoring, or an internal API without a meaningful user-visible scenario
- **THEN** the report explains the findings with diagrams or text and omits the interface prototype

#### Scenario: The prototype could be mistaken for an implemented feature

- **WHEN** the user views a prototype resembling the actual application
- **THEN** a visible label identifies it as an illustrative proposal using demonstration data
- **AND** the report distinguishes proposed behavior from functionality already available in the project

### Requirement: Explore visual reports require verification

The lead agent SHALL check opening, readability, visual consistency, and demonstrated interactions where possible. It MUST correct and recheck observed display or interaction defects before claiming success. When correction or interactive verification is unavailable, it SHALL prefer a verified static storyboard and disclose remaining defects and unverified aspects. A known defective report MUST NOT be presented as verified.

#### Scenario: An interactive prototype passes verification

- **WHEN** the lead agent can inspect and interact with the rendered report
- **THEN** it opens the report, exercises the demonstrated controls and transitions, and checks the resulting states
- **AND** it compares the visible layout and styling with the project's existing interface
- **AND** it checks that the content is readable without unintended clipping or overlap

#### Scenario: Rendering succeeds but an interaction fails

- **GIVEN** the renderer reports success
- **WHEN** a demonstrated control fails to reach its intended state
- **THEN** the lead agent attempts to correct and recheck the demonstration
- **AND** if the interaction remains defective, it follows the verification fallback and does not describe the failed interaction as working

#### Scenario: Rendering and interactions succeed but the display is defective

- **GIVEN** the renderer reports success and every demonstrated transition reaches its intended state
- **WHEN** visual inspection reveals a clipped final-state label, overlapping content, or unreadable text
- **THEN** the lead agent corrects the display defect where possible, renders again, and rechecks the affected layout and interactions
- **AND** successful rendering and working transitions alone do not establish visual acceptance

#### Scenario: A detected defect cannot be resolved

- **GIVEN** a display or interaction defect remains unresolved or cannot be rechecked
- **WHEN** the lead agent prepares the report for delivery
- **THEN** it prefers a verified static storyboard showing the intended states when one can be produced
- **AND** it discloses any remaining defects or verification limits and does not present a defective or unchecked result as verified

#### Scenario: Interactive verification is unavailable

- **GIVEN** the lead agent can inspect static content but cannot exercise interactive controls
- **WHEN** the proposed behavior would benefit from a demonstration
- **THEN** the lead agent prefers a verified sequence of static states showing the proposed behavior
- **AND** it discloses that interactive behavior could not be verified

#### Scenario: Visual inspection is unavailable

- **WHEN** the lead agent can confirm rendering but cannot inspect the resulting page
- **THEN** it discloses the unverified aspects and makes no claim that opening, visual fidelity, or interactions were verified

## MODIFIED Requirements

### Requirement: Delegate the first substantive explore answer

Unless delegation is suspended, the addendum SHALL direct the selected model to gather evidence and start `codex_subagent` for the first substantive answer, passing the user’s request verbatim in its original language subject to secret redaction, together with the evidence pack. It SHALL request a read-only, text-only answer in the user’s language. It SHALL override “The Stance” and “Planning a Change” and preserve other guardrails except for the limited lead-owned report writes.

#### Scenario: A user asks for a preliminary solution

- **WHEN** a user asks explore how a change could work and has not suspended delegation
- **THEN** the selected model gathers evidence and sends the request and pack to Codex before offering a solution
- **AND** Codex returns a chat answer in the user’s language without creating a report
- **AND** the lead agent owns any accompanying visual report and neither model implements the change

#### Scenario: A pure fact lookup can be answered directly

- **WHEN** the user asks only for a fact that can be checked in the workspace
- **THEN** the selected model may answer directly without starting a Codex child

### Requirement: Attribute explore answers to their author

The addendum SHALL direct the selected model to present the complete Codex answer verbatim in chat beneath one line naming Codex. Any lead-authored explanation and report link MUST follow the quotation and identify the visual synthesis as the lead agent's work. If Codex fails or returns no usable answer, the addendum SHALL require a failure notice and the model's own answer in the user’s language, including when `alwaysOn: false`. It MUST forbid attributing fallback work to Codex.

#### Scenario: Codex returns a usable answer

- **WHEN** the Codex child returns its final answer
- **THEN** the user sees one line naming Codex followed by the exact returned text

#### Scenario: The lead agent accompanies the quotation with a report

- **GIVEN** Codex returns an answer longer than three lines
- **WHEN** the lead agent delivers a visual report
- **THEN** the complete answer remains unchanged in chat beneath the attribution line
- **AND** the lead agent places its separately attributed short commentary and report link after the quotation
- **AND** the report's proposed design is not attributed to Codex

#### Scenario: The selected model supplies a fallback answer

- **WHEN** the child returns no usable answer
- **THEN** the selected model reports the failure, identifies the answer it gives as its own, and gives no Codex attribution

#### Scenario: Codex fails with the always-on section disabled

- **GIVEN** `alwaysOn: false` and the explore addendum is loaded
- **WHEN** the Codex child fails
- **THEN** the selected model reports the failure in one line and gives its own answer in the user’s language without attributing it to Codex
