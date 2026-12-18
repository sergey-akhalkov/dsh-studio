# Spec Delta

## ADDED Requirements

### Requirement: Bounded illustrative prototypes in Explore reports

The loaded answer-page policy SHALL permit the lead agent to embed a bounded HTML and CSS prototype in an `html` fence within an Explore report when standard components cannot express the proposed interaction. The prototype MUST remain inside the single rendered page, confine its styling to the demonstration, and use only hardcoded states. It MUST NOT introduce JavaScript, external resources, live services, or real feature logic.

#### Scenario: Standard components cannot represent the proposed interaction

- **WHEN** an Explore report needs to demonstrate a project-specific interface with manually selectable states and animated transitions
- **THEN** the lead agent can include a bounded HTML and CSS demonstration in the Markdown draft
- **AND** the bundled renderer produces one self-contained HTML file containing both the explanation and the demonstration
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

When the user requests a page, a flow, comparison, hierarchy, ranked list, or state machine carries a complex explanation, or a substantive Explore investigation qualifies for a report, the agent SHALL render a compact Markdown draft with the bundled CLI. The CLI MUST produce one self-contained HTML file. The agent MUST NOT hand-write HTML, CSS, or SVG coordinates except for the bounded HTML and CSS prototype permitted in Explore reports.

#### Scenario: Requested page

- **WHEN** the user asks for a visual explanation or a page
- **THEN** the agent renders the drafted page with the bundled CLI and returns the rendered file

#### Scenario: Proactive page for a complex explanation

- **WHEN** the answer explains a flow, architecture, comparison of three or more options, hierarchy, ranked findings, or state machine, and the user did not ask for a page
- **THEN** the agent renders the page and returns it with a short introduction and a link

#### Scenario: Simple answer stays text

- **WHEN** the answer is a one-line fact, a code-change reply that is only a diff, an internal delegated report returned to a parent agent, or a request for plain text
- **THEN** the agent answers in text and renders no page

#### Scenario: Delegated research contributes to a user-facing reply

- **GIVEN** a child agent has returned its research as text to the lead agent
- **WHEN** the lead agent prepares a substantive Explore reply for the user and answer pages are available and unsuspended
- **THEN** the internal delegated-report exclusion does not apply to the lead agent's reply
- **AND** the lead agent renders one visual report even when the answer falls outside the ordinary complexity triggers

#### Scenario: A child returns an internal research report

- **WHEN** a parent agent delegates text-only research for a user-facing Explore report
- **THEN** the child returns its findings as text without rendering a page
- **AND** the parent agent retains responsibility for the user-facing report

### Requirement: Workspace page and presentation

The draft MUST be written inside the session workspace and rendered by file path so the CLI saves no draft copy of its own. The page MUST be written under `<workspace>/.tmp/answers/`, never in a home or system temporary directory. The agent SHALL call `present` with the absolute page path and end the reply with a link to it. Its own accompanying text MUST stay within 2–3 lines without repeating the page content. Required verbatim quotations and their attribution MUST be excluded from this limit.

#### Scenario: Page delivered inside the app

- **WHEN** a page renders successfully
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
- **WHEN** a material refinement requires an updated report
- **THEN** the revised page is rendered at the same absolute path
- **AND** the agent presents and links the updated page without producing a second report for the investigation

### Requirement: Always-on trigger section

The plugin SHALL register one always-on system-prompt section named `dsh-studio:answer-page` at order 140 directing the agent, before composing a reply, to load `answer-me-with-html` and render one page for a flow, architecture, request path, comparison of three or more options, hierarchy, ranked findings, or state machine without waiting to be asked. The delegated-report exclusion SHALL apply to reports returned to a parent. With `alwaysOn: false` the plugin SHALL register only the skill.

#### Scenario: Default prompt

- **WHEN** the answer-page row is active with default configuration
- **THEN** the assembled system prompt contains the section and the skill catalog lists `answer-me-with-html`

#### Scenario: Proactive page

- **WHEN** the user asks a complex explanation without asking for a page
- **THEN** the agent renders one page and returns a short introduction that links it

#### Scenario: Configuration opt-out

- **WHEN** the row is configured with `alwaysOn: false`
- **THEN** the prompt contains no section and the skill remains cataloged and loadable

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
- **WHEN** a substantive follow-up changes the proposal
- **THEN** the lead agent provides its chat reply without automatically rendering a new page or updating the existing report

#### Scenario: Upstream reminder stays off

- **WHEN** the section text is present in the prompt
- **THEN** it does not enable the upstream `[answer-me-with-html always-on]` reminder
