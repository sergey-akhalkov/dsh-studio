# Spec Delta

## ADDED Requirements

### Requirement: Journey-first delivery contract for UX-affecting changes

The delivery guidance SHALL require UX-affecting changes to implement a user-approved journey and
selected variant. It SHALL record at least three complete journey variants shown and user-chosen
before implementation, including direct Propose/Update, and require Don't Make Me Think and
pixel-perfect product consistency. design.md SHALL link the tracked reference and record the journey,
states and selection; material UX changes need renewed approval, while polishing a chosen variant
does not.

#### Scenario: Direct Propose or Update

- **WHEN** Propose or Update handles a UX-affecting change without a preceding Explore
- **THEN** the guidance requires at least three complete journey variants to be shown and one chosen
  by the user before spec review and implementation
- **AND** the existing feasibility and approved-reference gates apply to the chosen variant
- **AND** the implementation task cannot be approved with only one variant or an agent-chosen variant

#### Scenario: Recorded journey and selection

- **WHEN** a plan is prepared for a UX-affecting change
- **THEN** `design.md` links the tracked approved reference and records the journey outcome, entry,
  steps, actors, handoffs, wait and recovery states, boundaries, selected variant and evidence that
  at least three complete variants were shown and the user chose one

#### Scenario: Small and non-UX changes

- **WHEN** a small change still affects what a user sees, reads, chooses, does or waits for
- **THEN** the three-variant requirement applies to the affected journey or fragment
- **WHEN** an internal change has no user-visible or user-journey effect
- **THEN** the three-variant and prototype requirements do not apply

#### Scenario: Polish and material UX change

- **WHEN** the work polishes the chosen variant without changing the approved journey or UX
- **THEN** no new set of three variants is required
- **WHEN** an improvement materially changes the approved journey, reference or UX
- **THEN** renewed user approval and a new spec review are required before implementation continues

#### Scenario: Spec review verifies the journey

- **WHEN** a spec reviewer checks a UX-affecting plan
- **THEN** the reviewer verifies the recorded journey, the evidence of three complete variants and
  user selection, the tracked reference and feasibility
- **AND** a missing or contradictory record blocks PASS

### Requirement: Integration review audit of final UI and user journey

Integration review SHALL evaluate the final UI and whole user journey, not only conformance and
fidelity to the approved prototype. The reviewer SHALL report a verdict on pixel-accurate product
consistency and on whether every step is self-evident under Don't Make Me Think, with concrete
evidence. Visible defects or justified simplifications inside the approved scope SHALL block PASS
until repaired and re-reviewed.

#### Scenario: Visible UI defect

- **WHEN** the final rendered interface is misaligned, clipped, inconsistent with the product, or
  otherwise visibly defective in the changed journey
- **THEN** the integration reviewer records a blocking finding with the affected state and evidence
- **AND** PASS is withheld until the defect is repaired and the affected review is repeated

#### Scenario: Journey friction

- **WHEN** a user must decode a label, guess the next action, repeat known input, wait without
  clarity, or follow an avoidable extra step in the changed journey
- **THEN** the integration reviewer records a blocking finding with the concrete user impact
- **AND** the finding is repaired within the approved scope or returned to the user when it changes
  the approved UX

#### Scenario: Clean UI and journey audit

- **WHEN** the reviewer finds no concrete visual defect or avoidable journey friction in the changed
  scope
- **THEN** `reviews/integration-review.md` records that verdict with the inspected evidence
- **AND** PASS may proceed only when all other integration requirements are also met

#### Scenario: Reviewer reports, author repairs

- **WHEN** integration review returns a UI or journey finding
- **THEN** the read-only reviewer does not edit the implementation
- **AND** the author repairs the cause, and any code change invalidates the prior PASS for re-review

### Requirement: GIF-stage UI and journey audit before PR

During GIF recording and inspection of the saved recording, the author SHALL walk the approved
journey as a first-time user and audit UI precision, Don't Make Me Think clarity and avoidable
effort. Concrete UI defects or justified simplifications in the approved scope SHALL be repaired
before the final GIF and PR; affected checks and review SHALL rerun and the GIF SHALL be recorded
again from the final reviewed tree.

#### Scenario: Recording-time audit

- **WHEN** the author records the final GIF on the approved tree
- **THEN** the author inspects both the live journey and the saved recording for alignment, spacing,
  typography, control states, copy, feedback, steps, waits, handoffs and recovery
- **AND** the audit applies the Don't Make Me Think and product-consistency criteria, not only the
  approved-prototype comparison

#### Scenario: Fix before final GIF and PR

- **WHEN** the recording-time audit finds a concrete UI defect or a justified simplification inside
  the approved scope
- **THEN** the author fixes it, reruns affected checks, repeats integration review when code changed,
  and records a new final GIF from the reviewed tree
- **AND** the PR is not opened or updated with the earlier GIF or known defect

#### Scenario: No masking or stale recording

- **WHEN** the recorded path contains avoidable friction or a visible defect
- **THEN** the author MUST NOT hide it by editing out steps or attach a GIF from an earlier build
- **AND** the final PR GIF reflects the final reviewed implementation

#### Scenario: Open PR update

- **WHEN** an already-open PR receives a changed result or GIF
- **THEN** the same audit, repair, re-review and re-record rules apply before publishing the update

#### Scenario: Material UX change during the audit

- **WHEN** an improvement would materially change the approved journey, reference or UX
- **THEN** renewed user approval and spec review are required before applying it
- **AND** a fix that only restores the approved result does not require a new design cycle

#### Scenario: No visible behavior

- **WHEN** a change has no visible behavior and GIF evidence is not applicable
- **THEN** the delivery record states why GIF evidence is not applicable
- **AND** no recording-time UI audit is invented
