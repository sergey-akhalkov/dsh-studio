# Spec Delta

## ADDED Requirements

### Requirement: Bounded illustrative prototypes in Explore reports

The loaded answer-page policy SHALL permit the lead agent to embed a bounded HTML and CSS prototype in an `html` fence within an Explore report when standard components cannot express the proposed interaction. The prototype MUST remain inside the single rendered page, confine its styling to the demonstration, and use only hardcoded states. It MUST NOT introduce JavaScript, external resources, live services, or real feature logic.

#### Scenario: Standard components cannot represent the proposed interaction

- **WHEN** an Explore report needs to demonstrate a project-specific interface with manually selectable states and animated transitions
- **THEN** the lead agent can include a bounded HTML and CSS demonstration in the Markdown draft
- **AND** the installed native renderer produces one self-contained HTML file containing both the explanation and the demonstration
- **AND** the demonstration's styling leaves the surrounding report and renderer controls unchanged

#### Scenario: The demonstration operates offline

- **GIVEN** the rendered report is opened without network access or a running project
- **WHEN** the user advances through the demonstration
- **THEN** the intended hardcoded states remain available without network requests, application services, or project data
- **AND** the demonstration requires no prototype-authored scripts or inline JavaScript event handlers

#### Scenario: A proposed action would have real effects

- **WHEN** a prototype depicts an action such as sending a message, sharing a session, or saving a setting
- **THEN** activating the control changes only the illustrative state within the page
- **AND** it does not send a message, publish data, persist application settings, or modify project files

#### Scenario: Standard components express the explanation

- **WHEN** an Explore report can communicate the findings through the renderer's standard diagrams, tables, or text
- **THEN** the agent uses those components without introducing a hand-written page layout or custom prototype markup

### Requirement: Explore report content protects private data

The lead agent SHALL use synthetic demonstration data and exclude credentials, secret values, and private application or session data from the entire Explore report draft and rendered file. This requirement MUST apply to source content retained inside the HTML as well as visible content.

#### Scenario: Workspace evidence contains sensitive values

- **GIVEN** the investigated interface displays real account details, session content, or credentials
- **WHEN** the lead agent prepares a demonstration of that interface
- **THEN** the report uses synthetic substitutes that preserve the relevant visual structure
- **AND** the original sensitive values are absent from the draft, visible page, and embedded source

## MODIFIED Requirements

### Requirement: Page from a drafted source

The agent SHALL render a compact Markdown draft with the bundled CLI for a requested page, a qualifying complex explanation, or an eligible Explore report. An explicit page or visual explanation request takes precedence over automatic exclusions. Explore's missing or incompatible skill fallback applies to both paths. The CLI MUST produce one self-contained HTML file. Hand-written HTML, CSS, and SVG coordinates are forbidden except for bounded Explore prototype HTML and CSS.

#### Scenario: Requested page

- **GIVEN** a compatible rendering skill is available
- **WHEN** the user explicitly asks for a visual explanation or a page
- **THEN** the agent renders the drafted page with the bundled CLI and returns the rendered file subject to the applicable rendering and verification fallback
- **AND** an automatic exclusion for a simple answer or minor clarification does not suppress the explicit request

#### Scenario: Proactive page for a complex explanation

- **GIVEN** automatic pages are active, a compatible rendering skill is available, and no applicable text-only exception applies
- **WHEN** the answer explains a flow, architecture, comparison of three or more options, hierarchy, ranked findings, or state machine, and the user did not ask for a page
- **THEN** the agent renders the page and returns it with a short introduction and a link

#### Scenario: Simple answer stays text

- **GIVEN** the user has not explicitly requested a page or visual explanation
- **WHEN** the answer is a one-line fact, a code-change reply that is only a diff, an internal delegated report returned to a parent agent, a minor Explore clarification that leaves the proposal unchanged, or a request for plain text only
- **THEN** the agent answers in text and renders no page

#### Scenario: An Explore clarification explains an existing flow

- **GIVEN** the loaded Explore skill classifies a follow-up as a minor clarification that leaves the proposal unchanged
- **WHEN** the answer explains a previously proposed flow or sequence of state transitions without an explicit request for a page or visual explanation
- **THEN** the Explore text-only exception takes precedence over the general automatic rendering policy
- **AND** the agent neither creates a page nor updates the existing report

#### Scenario: An Explore clarification explicitly requests a page

- **GIVEN** the current Explore investigation already has a report and a compatible rendering skill is available
- **WHEN** the user explicitly requests an HTML page repeating the existing state sequence without changing the proposal
- **THEN** the agent renders the clarification at the existing report path and repeats the applicable verification checks
- **AND** it presents the updated report without creating a second page for the investigation

#### Scenario: Delegated research contributes to a user-facing reply

- **GIVEN** a child agent has returned its research as text to the lead agent
- **WHEN** the lead agent prepares an eligible substantive Explore reply for the user with a compatible rendering skill and unsuspended answer pages
- **THEN** the internal delegated-report exclusion does not apply to the lead agent's reply
- **AND** the lead agent renders one visual report even when the answer falls outside the ordinary complexity triggers

#### Scenario: A child returns an internal research report

- **WHEN** a parent agent delegates text-only research for a user-facing Explore report
- **THEN** the child returns its findings as text without rendering a page
- **AND** the parent agent retains responsibility for the user-facing report

#### Scenario: A local override lacks the offline adapter policy

- **GIVEN** a project or user skill named `answer-me-with-html` takes precedence over the DSH adapter
- **AND** the resolved skill lacks a compatible offline adapter policy
- **WHEN** an Explore report is explicitly requested or would otherwise trigger automatic rendering
- **THEN** the agent respects the local override and follows the Explore unavailable-skill fallback without rendering or writing report artifacts
- **AND** it preserves the chat answer, states that no report was produced, and omits missing or stale report links and presentation cards

### Requirement: Workspace page and presentation

The agent MUST render a draft by its workspace file path to avoid saved copies. The page MUST stay under `<workspace>/.tmp/answers/`, never in a home or system temporary directory. After applicable checks and handling any defects, the agent SHALL call `present` with the final absolute path and end its 2–3 lines of commentary with a link to it. The commentary MUST NOT repeat page content. Required verbatim quotations and attribution are outside this limit.

#### Scenario: Page delivered inside the app

- **GIVEN** rendering succeeds and the agent has completed the applicable verification or fallback procedure
- **WHEN** the agent delivers the resulting page
- **THEN** the file exists under the workspace `.tmp/answers/`, the reply carries a link to it, and the page is presented as a deliverable card

#### Scenario: No writes outside the workspace

- **WHEN** any draft is rendered, including one that fails or carries warnings
- **THEN** neither the page nor a saved draft is written outside the workspace

#### Scenario: An Explore reply contains a required quotation

- **GIVEN** the lead agent must reproduce a multi-paragraph Codex answer verbatim
- **WHEN** the lead agent delivers the accompanying report
- **THEN** the full quotation and its attribution remain in chat outside the 2–3 line limit
- **AND** the lead agent's own accompanying text stays within that limit and ends with the Markdown link to the presented page

#### Scenario: An Explore report is refined

- **GIVEN** the lead agent has already presented a report for the current investigation
- **WHEN** an eligible material refinement or explicit page request requires an updated report and a compatible rendering skill remains available
- **THEN** the revised page is rendered at the same absolute path
- **AND** the agent completes the applicable verification or fallback procedure before presenting and linking the updated page

#### Scenario: Visual inspection finds a defect after successful rendering

- **GIVEN** an Explore report renders successfully and its controls work
- **WHEN** the lead agent observes clipping, overlapping content, or unreadable text
- **THEN** the agent attempts correction and repeats the affected checks before presentation
- **AND** if verification remains unsuccessful, it prefers a verified static storyboard and discloses remaining limitations
- **AND** it never presents a known defective page as verified

### Requirement: Always-on trigger section

The plugin SHALL register one always-on system-prompt section `dsh-studio:answer-page` at order 140. Before composing a reply it SHALL direct the agent to load `answer-me-with-html` and render one page automatically for a flow, architecture, request path, comparison of three or more options, hierarchy, ranked findings, or state machine. It MUST defer to Explore's automatic exclusions and exclude delegated reports to a parent. With `alwaysOn: false` the plugin SHALL register only its adapter over the installed native skill and no section.

#### Scenario: Default prompt

- **GIVEN** the native `answer-me-with-html` bundle is installed
- **WHEN** the answer-page row is active with default configuration
- **THEN** the assembled system prompt contains the section and the skill catalog lists `answer-me-with-html`

#### Scenario: Proactive page

- **GIVEN** a compatible rendering skill is available and no applicable text-only or suspension rule applies
- **WHEN** the user asks for a complex explanation without asking for a page
- **THEN** the agent renders one page and returns a short introduction that links it

#### Scenario: Explore text-only rules override the trigger

- **GIVEN** the automatic trigger is registered and the Explore skill is loaded
- **WHEN** a minor clarification matches the general flow or state-machine trigger without changing the proposal or explicitly requesting a page or visual explanation
- **THEN** the section's wording defers to the Explore text-only rules
- **AND** the agent answers in text without creating or updating a page

#### Scenario: An explicit request bypasses automatic exclusions

- **GIVEN** the automatic trigger is registered and a compatible rendering skill is available
- **WHEN** the user explicitly requests HTML for a clarification that would otherwise stay in text
- **THEN** the agent applies the requested-page policy independently of the automatic exclusions

#### Scenario: Configuration opt-out

- **GIVEN** the native `answer-me-with-html` bundle is installed
- **WHEN** the row is configured with `alwaysOn: false`
- **THEN** the prompt contains no section and the installed skill remains cataloged and loadable through the adapter

#### Scenario: The trigger distinguishes the recipient of a delegated report

- **WHEN** the always-on section is assembled
- **THEN** its wording identifies an internal report returned to a parent agent as the delegated-report exclusion
- **AND** it does not exclude a lead agent's user-facing explanation merely because it includes delegated research

#### Scenario: The trigger retains its existing budget

- **WHEN** the registered answer-page section is measured
- **THEN** its UTF-8 byte count does not exceed 600 bytes or 150 estimated tokens

### Requirement: Section suspension and upstream boundary

The section SHALL state that "stop answer pages" suspends automatic page creation for the rest of the session, including automatic Explore reports and refinements. It MUST NOT enable the upstream `[answer-me-with-html always-on]` reminder.

#### Scenario: Suspension

- **WHEN** the user says "stop answer pages"
- **THEN** the agent stops using the section for the rest of the session

#### Scenario: Suspension applies to Explore refinements

- **GIVEN** an Explore report exists and the user has suspended answer pages
- **WHEN** a substantive follow-up changes the proposal without explicitly requesting a page or visual explanation
- **THEN** the lead agent provides its chat reply without automatically rendering a new page or updating the existing report

#### Scenario: Upstream reminder stays off

- **WHEN** the section text is present in the prompt
- **THEN** it does not enable the upstream `[answer-me-with-html always-on]` reminder
