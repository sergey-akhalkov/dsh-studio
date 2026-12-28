# Spec Delta

## ADDED Requirements

### Requirement: Feasible option verification in Explore

Before offering options, the Explore guidance SHALL require the lead to verify each essential
mechanism against actual source and contracts of the pinned/installed target version and allowed
repositories. Active, available Codex collaboration SHALL independently verify the same. Options
SHALL record checked evidence; missing, future-API or unapproved external dependencies MUST NOT be
selectable.

#### Scenario: Option verified against real contracts

- **WHEN** Explore offers a UI, API, tool or skill option
- **THEN** the lead verifies its essential mechanism against the actual source and contracts of the
  pinned/installed target version and the allowed repositories
- **AND** when collaboration is active and Codex is available, the independent Codex draft verifies
  it too
- **AND** the lead merges material disagreements before offering options
- **AND** the offered option states its mechanism, scope, checked evidence, dependencies,
  unresolved assumptions, status and remaining limits

#### Scenario: Collaboration suspended or Codex unavailable

- **WHEN** Explore collaboration is suspended or Codex is unavailable, fails, times out or returns
  no usable draft
- **THEN** the lead-only draft keeps the same feasibility evidence threshold and discloses the
  limitation without fabricating Codex contribution
- **AND** it does not treat the lead-only check as a review verdict

#### Scenario: Missing or future capability

- **WHEN** an option depends on an API, slot or contract absent from the pinned/installed target
  version or available only in a future release
- **THEN** the guidance requires marking that option blocked and excluding it from the selectable
  variants

#### Scenario: Unapproved external change

- **WHEN** an option requires changing another repository or product, or waiting for its release,
  without explicit user acceptance, allowed scope and verified source/access
- **THEN** the option is a stated blocker and is not shown as implementable

#### Scenario: Unsettled critical assumption

- **WHEN** source and contracts do not confirm a critical property and no permitted bounded
  technical check settles it
- **THEN** the option remains unverified and is not offered for selection
- **AND** Explore performs no implementation to resolve it

#### Scenario: Research boundary preserved

- **WHEN** the feasibility gate completes in Explore
- **THEN** it grants no implementation approval and no review verdict

### Requirement: Verified prototype mechanisms in Explore

Explore prototypes SHALL demonstrate only verified mechanisms, and an illustrative label MUST NOT
excuse an impossible or out-of-scope flow. When only one mechanism is confirmed, visual directions
SHALL stay within it rather than inventing infeasible alternatives. Explore MUST NOT implement to
prove feasibility.

#### Scenario: Prototype shows verified mechanism

- **WHEN** Explore presents a prototype
- **THEN** every demonstrated interaction maps to a verified mechanism
- **AND** an illustrative label does not make an impossible or out-of-scope flow selectable
- **AND** visual directions remain within a confirmed mechanism when only one mechanism is viable
