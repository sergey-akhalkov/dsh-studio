# Spec Delta

## ADDED Requirements

### Requirement: Journey-first prototype selection in Explore

The delivered Explore guidance SHALL require any UX-affecting change to describe one user journey
with entry, actors, handoffs and recovery, then present at least three complete clickable journey
variants that differ structurally while staying product-native and feasible. The user SHALL choose
one variant before handoff; Explore SHALL report the chosen path, states and decision without writing
project artifacts. The report-embed limit SHALL NOT reduce the three standalone prototypes.

#### Scenario: UX-affecting change

- **WHEN** a change affects what a user sees, reads, chooses, does or waits for
- **THEN** Explore guidance requires one user journey from entry through the outcome, including
  actors, handoffs and recovery
- **AND** it requires at least three complete clickable variants, with no exception for small changes
  or a single confirmed mechanism

#### Scenario: Structurally different variants

- **WHEN** the three variants are produced
- **THEN** all share one user story, demonstration data and product visual language
- **AND** they differ in journey structure such as entry point, order of actions, main screen object,
  handoff or disclosure
- **AND** a colour, shadow or typography restyle alone is not a variant
- **AND** each variant exposes the relevant first-entry, waiting, success, error, cancel and return
  states

#### Scenario: User chooses before handoff

- **WHEN** Explore shows the variants
- **THEN** it waits for the user to choose one complete variant
- **AND** it reports the selected path, approved states and user decision for Propose/Update
- **AND** it does not choose for the user or implement the change

#### Scenario: Report embed and standalone files

- **WHEN** an Explore report embeds one bounded illustrative prototype
- **THEN** the report retains its single script-free embed limit
- **AND** the three complete interactive prototypes remain separate scratch files under
  `<workspace>/.tmp/answers/`
- **AND** Explore writes no OpenSpec artifact or project file

#### Scenario: No user-visible effect

- **WHEN** a change is internal and has no effect on a user interface or journey
- **THEN** the journey-variant requirements do not apply

### Requirement: Self-evident path and product fidelity in Explore

The delivered Explore guidance SHALL require journey prototypes to follow Don't Make Me Think and the
product's visual language: each state has an obvious next action and visible result, no unexplained
terminology or noise, and components, spacing, typography and copy follow the existing product. A UI
defect or avoidable friction found in a shown prototype SHALL be repaired before the direction is
offered for approval.

#### Scenario: Self-evident state

- **WHEN** a journey prototype shows a step or wait state
- **THEN** the next action and its result are self-evident without the author's explanation
- **AND** waiting is distinguishable from completion and an error names its cause and recovery

#### Scenario: Product-native visual result

- **WHEN** a prototype is constructed from the captured product interface
- **THEN** it reuses the product's components, tokens, typography, spacing and copy patterns
- **AND** stray, foreign or decorative details do not appear
- **AND** pixel-perfect is treated as visual consistency and precision rather than a fixed matrix of
  themes and window sizes

#### Scenario: Defect before approval

- **WHEN** an author or reviewer finds a visible UI defect or avoidable friction in a shown prototype
- **THEN** the prototype is repaired before the direction is offered for approval
- **AND** a known defect is not carried into handoff
