## Purpose

Provide an on-demand Explore workflow in which the current DSH model and Codex contribute to an evidence-based draft solution, with optional project-faithful visual demonstrations and explicit ownership boundaries.

## ADDED Requirements

### Requirement: Distinct on-demand Explore entry point

The plugin SHALL provide `dsh-openspec-explore` as an on-demand skill without registering an `openspec-explore` alias or an always-on delegation section. Official upstream skill names MUST remain independent. Normal user/project precedence MUST apply to deliberate overrides of the namespaced skill.

#### Scenario: Official global skills coexist

- **WHEN** official `openspec-explore` skills exist in a user or project skill root
- **THEN** `/dsh-openspec-explore` resolves independently to the replacement workflow
- **AND** the plugin neither overwrites nor deletes the upstream skills

#### Scenario: Deliberate namespaced override

- **WHEN** a higher-precedence user or project skill replaces `dsh-openspec-explore`
- **THEN** the host preserves that precedence and reports the override in workflow availability
- **AND** it does not claim the packaged collaboration policy controls the replacement

#### Scenario: Idle session

- **WHEN** the skill is not invoked
- **THEN** its full collaboration policy is absent from the prompt and no change-delegation section is registered

### Requirement: Explore activation and suspension

The workflow SHALL apply to an explicitly invoked Explore investigation and its follow-ups, ending when the user leaves Explore. `stop explore collaboration`, `stop change delegation`, or `normal mode` MUST suspend Codex collaboration for the session until explicitly resumed. Page suspension MUST remain independent.

#### Scenario: Investigation starts

- **WHEN** the user invokes `/dsh-openspec-explore` or explicitly requests the replacement Explore workflow
- **THEN** the lead applies its research and collaboration policy to that investigation

#### Scenario: Collaboration suspended

- **WHEN** the user uses a supported suspension phrase
- **THEN** subsequent Explore answers are lead-authored without new Codex calls until an explicit resume request
- **AND** reinvoking the skill alone does not clear suspension

#### Scenario: Investigation leaves Explore

- **WHEN** the user moves to implementation or another workflow
- **THEN** the Explore policy no longer authorizes collaboration or report writes for that work

### Requirement: Both models contribute to the draft

For a substantive investigation with collaboration active, the current DSH model SHALL gather evidence, request Codex's independent draft contribution, and develop its own evidence-based synthesis before delivering the proposed solution. Neither model MUST treat their agreement as implementation approval or a review verdict.

#### Scenario: Preliminary solution

- **WHEN** the user asks how a proposed change could work
- **THEN** Codex contributes a draft from the supplied evidence
- **AND** the DSH model evaluates it and contributes a separately identified synthesis covering the proposed direction, trade-offs, and open questions

#### Scenario: Models disagree

- **WHEN** the contributions recommend different approaches
- **THEN** the lead identifies the disagreement and explains its selected or unresolved direction using evidence rather than claiming consensus

#### Scenario: Pure lookup

- **WHEN** the user asks only for a verifiable fact or a minor clarification that leaves the proposal unchanged
- **THEN** the lead can answer directly without a Codex call

### Requirement: Sourced evidence and read-only handoff

Every Codex assignment SHALL contain the redacted verbatim request, a facts-only pack, the requested text deliverable, and a read-only boundary. `Facts` MUST have recheckable anchors, `Constraints` MUST identify sources, and `Open questions` MUST contain questions only. Analysis and proposals MUST remain outside the pack.

#### Scenario: Initial handoff

- **WHEN** the lead requests Codex's contribution
- **THEN** it supplies the user's original-language request, sourced evidence, and a request for a draft solution in the user's language
- **AND** it prohibits implementation, installation, file writes, report rendering, and review verdicts

#### Scenario: Evidence leaves a choice unresolved

- **WHEN** the evidence establishes current behavior but not the preferred design
- **THEN** the pack records the behavior and expresses the choice as a question without ranking answers

### Requirement: Fresh substantive follow-up calls

A substantive follow-up with collaboration active SHALL use a fresh `subagent_codex` call carrying the new request, refreshed evidence, and separately attributed relevant prior context. Prior proposals MUST NOT be relabeled as facts. The workflow MUST NOT rely on continuation messages to that tool.

#### Scenario: New constraint

- **WHEN** the user adds a constraint that changes the draft
- **THEN** the lead starts a fresh call containing the new request and necessary prior Codex and lead contributions
- **AND** it distinguishes those contributions from the updated facts pack

### Requirement: Attribution and lead synthesis

The lead SHALL present a usable Codex answer verbatim in chat beneath a Codex attribution line, followed by separately identified lead synthesis or its report introduction. Findings, proposals, and unresolved questions MUST remain distinguishable. The lead MUST NOT attribute its additions or report authorship to Codex.

#### Scenario: Chat-only draft

- **WHEN** Codex returns a usable answer and no report is produced
- **THEN** the answer appears under Codex attribution and the lead's own synthesis follows separately

#### Scenario: Draft with a report

- **WHEN** the lead produces a visual report
- **THEN** the complete Codex answer remains in chat
- **AND** the report contains the lead's synthesized proposal with distinct findings and open questions
- **AND** the lead's short accompanying commentary identifies its ownership and links the report

### Requirement: Redaction on every handoff

The lead SHALL replace credentials, tokens, keys, and secret values with synthetic markers throughout every outgoing Codex request, evidence pack, and prior-context section. It MUST identify the categories redacted without repeating secret values and preserve the user's remaining wording.

#### Scenario: Secret first appears in a follow-up

- **WHEN** a substantive follow-up introduces a token
- **THEN** every occurrence is replaced before the fresh Codex call
- **AND** the user is told that the token was redacted without seeing its value repeated

### Requirement: Explicit collaboration fallback

If Codex is unavailable, fails, times out, or returns no usable answer, the lead SHALL state the failure briefly and provide its own draft in the user's language. Suspended collaboration SHALL also allow a lead-authored answer. Fallback work MUST NOT be attributed to Codex, and model selection MUST remain native-route configuration.

#### Scenario: Codex unavailable

- **WHEN** the configured route cannot return a usable contribution
- **THEN** the lead explains the limitation and supplies its own evidence-based draft without claiming Codex participation

#### Scenario: Native model changes

- **WHEN** the native Codex route's model configuration changes
- **THEN** subsequent calls use that configuration without changing the skill's policy text

### Requirement: Lead-owned visual report eligibility

The lead SHALL produce one `answer-me-with-html` report by default for a substantive investigation when compatible rendering is available. Plain-text-only requests MUST stay in chat. Without an explicit page request, fact lookups, minor unchanged-proposal clarifications, and suspended pages MUST create or update no report.

#### Scenario: Substantive exploration

- **WHEN** the user requests a substantive draft and compatible rendering is available with pages active
- **THEN** the lead produces one report distinguishing findings, its proposed synthesis, and open questions

#### Scenario: Minor flow clarification

- **WHEN** a follow-up only repeats an existing state sequence without requesting a page
- **THEN** the answer stays in chat even if the general answer-page trigger recognizes a flow

#### Scenario: Explicit page during suspension

- **WHEN** pages are suspended and the user explicitly requests an HTML explanation
- **THEN** the lead renders that reply if compatible rendering is available
- **AND** automatic pages remain suspended afterward

#### Scenario: Collaboration unavailable

- **WHEN** the lead provides a substantive fallback or collaboration is suspended
- **THEN** report eligibility remains independent of Codex participation

### Requirement: Compatible rendering and graceful fallback

The workflow SHALL respect the resolved answer-page skill and require a compatible offline, confined-write, bounded-prototype policy before report writes. Missing or incompatible skills and exhausted rendering retries MUST preserve the chat answer, report the limitation, and produce no missing or stale deliverable link or card.

#### Scenario: Local answer-page override is incompatible

- **WHEN** a user or project override lacks the required policy
- **THEN** the lead preserves its precedence, performs no report writes, and answers in chat
- **AND** it does not bypass the skill by invoking the renderer directly

#### Scenario: Rendering fails

- **WHEN** permitted rendering retries are exhausted
- **THEN** the lead preserves the chat answer and says that no report was produced for the reply
- **AND** an earlier report is not presented as the current result

### Requirement: Project-faithful animated prototypes

When a visible interaction helps evaluate the proposal, the report SHALL include a labelled illustrative prototype grounded in the project's existing design. It MUST use synthetic data and manually navigable predetermined states with animated transitions, keyboard operation, and reduced-motion support, subject to verification fallback.

#### Scenario: User-facing feature

- **WHEN** a proposed feature has a meaningful visible interaction
- **THEN** the lead inspects existing interface references and demonstrates relevant initial, intermediate, and resulting states
- **AND** the user can advance, return, and repeat the scenario without executing the feature

#### Scenario: Internal change

- **WHEN** the investigation has no meaningful user-visible interaction
- **THEN** the report uses diagrams or explanatory text without inventing an interface prototype

#### Scenario: Proposed behavior resembles the application

- **WHEN** the prototype appears similar to an implemented interface
- **THEN** a visible label identifies it as proposed illustrative behavior using demonstration data

### Requirement: Bounded offline prototype content

The report SHALL use standard answer-page components where sufficient and at most one bounded HTML/CSS prototype fence where needed. Prototype content MUST contain no authored scripts, event handlers, external resources, live requests, persistence, or real application actions. Styles and identifiers MUST remain scoped to the prototype.

#### Scenario: Demonstration control

- **WHEN** the user activates a prototype control
- **THEN** only predetermined illustrative page state changes
- **AND** no message, setting, project file, or application data is changed

#### Scenario: Standard explanation is sufficient

- **WHEN** diagrams, tables, panels, or text express the proposal adequately
- **THEN** the lead uses those components without introducing custom page layout or a prototype fence

### Requirement: Confined and sanitized report writes

Only the lead SHALL write report drafts, rendered HTML, and renderer state under `<workspace>/.tmp/answers/`. All report paths MUST remain contained after symlink resolution. Sanitization MUST cover visible and embedded source. The exception MUST NOT authorize project edits, implementation, installation, or Codex writes.

#### Scenario: Report preparation

- **WHEN** a report is eligible and compatible rendering is available
- **THEN** the draft is passed by file path, output is explicit, renderer state stays under `.tmp/answers/.am`, and update checks and automatic opening are disabled
- **AND** no report artifact is written outside the permitted directory

#### Scenario: Embedded source

- **WHEN** the renderer retains the draft inside the HTML
- **THEN** the retained source contains no credentials, secrets, or private session/application data

#### Scenario: Escaping path

- **WHEN** a report destination resolves outside the permitted directory
- **THEN** the lead performs no write through that path and reports the limitation

### Requirement: Verify before presentation

The lead SHALL check opening, readability, visual fidelity, clipping, overlap, every demonstrated state, and the return path where inspection permits. It MUST correct and recheck observed defects before claiming success. Unavailable verification MUST be disclosed; a verified static storyboard SHALL be preferred when interactive verification cannot succeed.

#### Scenario: Interactive report

- **WHEN** visual and interactive inspection are available
- **THEN** the lead opens the report, exercises its controls and return path, and compares its appearance with project references before presentation

#### Scenario: Display defect despite working controls

- **WHEN** inspection finds clipping, overlap, or unreadable text
- **THEN** the lead corrects and rechecks the affected layout and states
- **AND** rendering success and working controls alone do not count as visual acceptance

#### Scenario: Interactive inspection unavailable

- **WHEN** static inspection is available but controls cannot be exercised
- **THEN** the lead prefers a verified static storyboard and discloses the missing interaction verification

#### Scenario: Only rendering can be checked

- **WHEN** the lead can confirm file generation but cannot inspect the result
- **THEN** it discloses that opening, appearance, and interactions remain unverified and makes no contrary success claim

### Requirement: Reuse and refine one report per investigation

Eligible material refinements and explicit page requests for the same investigation SHALL reuse the report path and repeat verification. Separate investigations MUST use distinct available paths. Ineligible clarifications and suspended automatic pages MUST leave existing reports untouched. Failed refinement MUST preserve an earlier successful report without presenting it as current.

#### Scenario: Material refinement

- **WHEN** new constraints change an investigation's draft and report eligibility remains satisfied
- **THEN** the lead updates the existing report path and verifies the revised content and affected states

#### Scenario: Separate investigation

- **WHEN** the user starts a different investigation
- **THEN** its report uses a distinct path without overwriting the earlier investigation

#### Scenario: Failed refinement

- **WHEN** a new render fails
- **THEN** the earlier successful report remains intact
- **AND** the reply provides current chat content without a stale report card or link
