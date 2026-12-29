# Spec Delta

## ADDED Requirements

### Requirement: Native answer-me-with-html design guidance

For relevant architecture and design investigations, the Explore guidance SHALL direct the lead to explain the solution in the existing HTML report using only native `answer-me-with-html` components. It MUST reuse `explorer` for C4-like levels and `flow` with groups and `steps` for boundaries, roles and technologies. It MUST stay within the existing scratch report lifecycle and MUST NOT require a new renderer, artifact type or upstream change.

#### Scenario: Relevant multi-level architecture

- **WHEN** an eligible Explore investigation needs to explain an architecture with nested levels
- **THEN** the guidance selects `explorer` levels and `flow` diagrams with groups and `steps`
- **AND** it asks for the smallest useful set of levels with roles and technologies explained
- **AND** it does not invent a UI prototype for an internal architecture change

#### Scenario: Report uses only native diagram components

- **WHEN** the guidance asks for an architecture or UML view inside an Explore report
- **THEN** the view uses the installed native components rather than hand-authored HTML, CSS or SVG
- **AND** trivial clarifications and investigations with no design value require no such diagrams

### Requirement: Native diagram change semantics

The guidance SHALL assign green `+` to new, blue `~` to changed and red `-` to removed elements, with unchanged elements neutral, and SHALL apply markers to relationships where the component supports them. It MUST use `state` and `er` where their change markers work, keep `class` and `sequence` neutral, show a replaced relationship as removed plus added, and MUST NOT claim typed C4, validated cross-level consistency or a blue changed relationship.

#### Scenario: Changed elements use the semantic colors

- **WHEN** a native diagram marks entities or relationships for a plan
- **THEN** new items use `+` and green, changed items use `~` and blue, and removed items use `-` and red
- **AND** unchanged or reused items stay neutral rather than receiving a change color
- **AND** a static highlight such as `*` is not presented as a change marker

#### Scenario: C4-like levels are an explicit convention

- **WHEN** `explorer` or `flow` presents a C4-like context, container or component level
- **THEN** groups express boundaries and `steps` or labels explain roles and technologies
- **AND** the guidance states that the renderer does not type or validate C4 elements or cross-level consistency

#### Scenario: Relationship changes have no blue state

- **WHEN** a diagram changes a relationship, including its label or contract
- **THEN** the old relationship is removed with `-` and red and the new relationship is added with `+` and green
- **AND** the guidance does not use `~` on a relationship or present a single blue relationship as supported

#### Scenario: UML views stay honest about markers

- **WHEN** `class` or `sequence` shows types, members or messages
- **THEN** the guidance keeps those views neutral because they have no change markers
- **AND** it uses marker-capable `state` or `er` views when the change semantics must be visible

### Requirement: Design diff theme delivery and installation

The plugin SHALL ship the approved `design-diff` theme asset and append its runtime path to delivered Explore guidance. For a report using change markers, the lead SHALL copy the asset to `<workspace>/.tmp/answers/.am/themes/design-diff.json` within the confined renderer home and select `theme: design-diff`. The guidance SHALL state that this theme also colors warnings blue. If the theme cannot be installed, the report SHALL disclose the default palette instead of claiming the approved colors.

#### Scenario: Delivered guidance names the theme asset

- **WHEN** the plugin delivers the `openspec-explore` skill
- **THEN** its appended guidance names the runtime path of the shipped `design-diff` theme asset
- **AND** the same path is available to the read-only rulebook without changing other workflow skills

#### Scenario: Marker report installs the approved palette

- **WHEN** the lead renders an Explore report with `+`, `~` or `-` markers
- **THEN** it copies the shipped asset into `<workspace>/.tmp/answers/.am/themes/design-diff.json` after confirming that destination stays in the renderer home
- **AND** the draft selects `theme: design-diff` so the self-contained report carries the approved colors

#### Scenario: Blue warnings are not change markers

- **WHEN** a marker report uses the `design-diff` theme and contains a warning callout or note
- **THEN** the guidance explains that the shared `--warn` token makes warnings blue as well as changed elements
- **AND** it does not treat a blue warning as a change marker or rely on color alone for severity

#### Scenario: Theme installation is unavailable

- **WHEN** the theme asset cannot be copied, is rejected by the renderer or leaves the confined renderer home
- **THEN** the report uses the default theme without presenting the palette as approved
- **AND** the reply states the palette limitation while preserving the chat answer and the report if it is otherwise valid
