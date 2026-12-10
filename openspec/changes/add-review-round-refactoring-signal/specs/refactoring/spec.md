## MODIFIED Requirements

### Requirement: Evidence-based audit

Before a refactor, the method SHALL create a read-only audit change that records a project brief,
baseline evidence, and an ROI register. Every candidate path MUST carry the nine factor values, its
score, and an evidence reference. The audit MUST examine available host review history. Fresh
reproductions across rounds support D (defect history). The structural decision they expose supports
A (architecture drag).

#### Scenario: Ranked register

- **WHEN** the audit runs
- **THEN** every candidate path has H, C, D, A, M, B, E, R, F values, a score, and evidence references

#### Scenario: Missing evidence

- **WHEN** a candidate's factor value has no evidence
- **THEN** the value is not accepted and the candidate is not eligible for selection

#### Scenario: No justified path

- **WHEN** no candidate has a justified gap
- **THEN** the method records that no refactor is needed and creates no refactor change

#### Scenario: Review history supports the factor values

- **WHEN** fresh reproductions reopen a P0 class across rounds in one area
- **THEN** the auditor cites the reproductions as evidence for D and identifies the structural decision they expose when using them as evidence for A

#### Scenario: Review evidence is incomplete

- **WHEN** review history is unavailable or the records cannot establish the round, area, class, or fresh reproduction
- **THEN** the auditor records the evidence gap, excludes the unsupported rounds from the count, and continues the audit with the other available sources

### Requirement: ROI selection and overrides

The method SHALL select the highest-ROI eligible path. A hard override MUST outrank the score and MUST
be exempt from repeat exclusion: an active P0/P1 defect or incident, a security or data risk, a
critical contract contradiction, or fresh reproductions reopening the same P0 class in the same area
in three or more distinct review rounds. Each reproduction MUST trace the failure to the same structural
decision. A threshold set by the host project's non-convergence policy MUST take precedence.

#### Scenario: Highest ROI

- **WHEN** several candidates are eligible and no hard override exists
- **THEN** the highest-ROI candidate is selected and the rejected candidates are recorded

#### Scenario: Hard override

- **WHEN** an active P0/P1, a security or data risk, or a critical contract contradiction exists
- **THEN** that path is selected before score-based candidates

#### Scenario: Previous area excluded

- **WHEN** the top-scored path is the previous cycle's area and no hard override applies
- **THEN** the next eligible path is selected

#### Scenario: WIP limit

- **WHEN** an audit or an unclassified refactor change is still active
- **THEN** no new audit starts

#### Scenario: Third qualifying round in the previous area

- **WHEN** the host policy supplies no threshold and a fresh reproduction reopens the same P0 class in the same area in each of three distinct review rounds, with all three reproductions tracing the failure to the same structural decision
- **THEN** the auditor records a hard override and presents that path for approval ahead of higher-scoring candidates, even if it was the previous cycle's area

#### Scenario: Host policy sets a four-round threshold

- **WHEN** the host policy requires four qualifying rounds and only three qualify
- **THEN** ordinary selection applies, including any independently justified hard override
- **AND** a fourth distinct round triggers the review-round override when its fresh reproduction reopens that class in that area through the same structural decision

#### Scenario: Duplicate reports and multiple findings in one round

- **WHEN** one reproduction is reported repeatedly or several findings are recorded in a single round for one area and class
- **THEN** repeat reports add no qualifying round and each round with a fresh reproduction tied to the same structural decision counts once
- **AND** two qualifying rounds under the default threshold leave ordinary selection in effect, including any independently justified hard override

#### Scenario: Findings span classes or areas

- **WHEN** the findings reach the effective threshold only by combining different P0 classes or different areas
- **THEN** the auditor evaluates each area and class separately and applies ordinary selection to each path, including any independently justified hard override

#### Scenario: Same area and label with independent causes

- **WHEN** three distinct rounds under the default policy report lost records labeled `state-persistence` in one storage module, and the fresh reproductions trace the losses to three independent causes (a migration error, a write to the wrong path, and a stale-copy overwrite)
- **THEN** each cause has one qualifying round, so none reaches the three-round threshold and ordinary selection applies, including any independently justified hard override

### Requirement: Audit change contract

The audit SHALL be an OpenSpec change named `audit-*` that declares `skip_specs: true` and changes no
product behavior. It MUST record the state snapshot, the ROI register, the candidate path records, and
the decision, and MUST close when the refactor change exists or the no-path decision is recorded.
For a review-round override, the audit MUST link the round evidence to the path record and summarize
the threshold, its source, and the selection decision in `design.md`.

#### Scenario: Creation

- **WHEN** the audit starts
- **THEN** an `audit-*` change exists with `skip_specs: true` and a state snapshot

#### Scenario: No product delta

- **WHEN** the audit change is validated
- **THEN** it contains no product requirement delta

#### Scenario: Close

- **WHEN** the refactor change exists or no path is justified
- **THEN** the audit change is closed with the decision recorded

#### Scenario: Review-round evidence is available at path approval

- **WHEN** the auditor proposes a path under the review-round override
- **THEN** `audit.md` cites the source findings and `findings/P-<n>.md` records the area, P0 class, each qualifying round identifier, its finding reference, and what its fresh reproduction demonstrates
- **AND** the path record explains the decision the current structure permits and the proposed structural target
- **AND** before presenting the path for approval, the auditor records the effective threshold, its source (default or cited host policy), and the reason for selection in the audit's `design.md`

### Requirement: Separate refactor change

After path approval, the method SHALL create a separate OpenSpec change named `refactor-*` for exactly
one path. The change MUST state that behavior is preserved and MUST carry the target structure, the step
plan, the verification contract, and the ratchet. For a review-round override, the target MUST identify
the decision that allowed the class to recur and the single invariant, state model, or structured
input that removes it.

#### Scenario: One path

- **WHEN** the refactor change is created
- **THEN** it names exactly one selected path and its scope

#### Scenario: Behavior preservation

- **WHEN** the change is reviewed
- **THEN** it states that no product behavior changes and names the oracles that prove it

#### Scenario: No refactor change

- **WHEN** no path is justified or approved
- **THEN** no `refactor-*` change is created

#### Scenario: Approved target carries the class into verification

- **WHEN** the user approves a path selected under the review-round override
- **THEN** the refactor's `design.md` links the recurring P0 class and the current decision to the approved structural target and specifies the class reproduction in its verification contract

#### Scenario: Another guard leaves the decision open

- **WHEN** a proposed target handles the latest reproduction with another guard while the same invalid decision remains possible
- **THEN** the auditor rejects that target and revises it before presenting the structural remedy for approval

### Requirement: Verification and ratchet

Before the refactor change closes, the behavior oracles MUST pass, the public contract diff MUST be
empty, performance MUST be within budget, the full suite MUST be green, the targeted measured metric
MUST improve without another metric regressing beyond its budget, and at least one automated ratchet
MUST guard the target architecture. For a review-round override, the ratchet MUST reproduce the original
P0 class, fail on the old structure, and pass on the target.

#### Scenario: Definition of done

- **WHEN** the refactor is proposed as done
- **THEN** the oracles, contract diff, performance budget, full suite, and before/after metrics are recorded

#### Scenario: Ratchet

- **WHEN** the refactor changes the architecture
- **THEN** an automated guard fails on a new violation of the target architecture

#### Scenario: Oracle rewrite

- **WHEN** an oracle asserted implementation details and had to be rewritten
- **THEN** the rewrite is justified, the behavior is re-proven, and the reason is recorded

#### Scenario: Class reproduction distinguishes the two structures

- **WHEN** the approved review-round path is verified using the same automated ratchet and class reproduction on both structures
- **THEN** the verification record shows the ratchet failing on the old structure for the original P0 class and passing on the target
- **AND** the behavior oracles pass on both structures

#### Scenario: Class-removal proof is missing

- **WHEN** either ratchet result is missing, the ratchet passes on the old structure, fails there for an unrelated reason, or fails on the target
- **THEN** the refactor records the missing proof and stays open
