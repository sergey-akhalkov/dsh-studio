# Spec Delta

## ADDED Requirements

### Requirement: Milestone Apply admission requires merged plan PR

When `reviews/delivery.json` exists, Apply and managed implementation mutations SHALL require a
valid record with `planPr.state: merged` and current canonical spec-review PASS. An absent or open
plan PR or an invalid record MUST close Apply and be denied by the Host with the unmet reason,
while edits inside the change directory and `reviews/` stay allowed. A missing record SHALL keep
PASS-only legacy admission; stale or findings keep Apply closed without reverting confirmed
milestones.

#### Scenario: Plan PR open blocks Apply

- **WHEN** canonical spec review is PASS, a valid record has `planPr` open and a bound author or
  delegated implementer calls a managed file mutation outside the change directory and `reviews/`
- **THEN** the Host denies the call with a reason naming the unmerged plan PR, while planning or
  review-record edits stay allowed

#### Scenario: Plan PR merged opens Apply

- **WHEN** a valid record has `planPr` merged and canonical spec admission is current PASS
- **THEN** the Host permits managed implementation mutations for the bound author and delegated
  implementer

#### Scenario: Invalid record blocks Apply

- **WHEN** canonical spec review is PASS and the record fails schema or sequence validation
- **THEN** the Host denies managed implementation mutations with the record error as the reason and
  grants no delivery milestone

#### Scenario: Missing record keeps legacy

- **WHEN** a change has no delivery record and canonical spec admission is current PASS
- **THEN** the Host keeps the existing PASS-only implementation admission

#### Scenario: Stale review after plan PR opens

- **WHEN** a valid record has `planPr` open and canonical spec review becomes stale or findings
- **THEN** the Host denies managed implementation mutations with the review reason while the
  confirmed Propose milestone remains done and Apply stays closed until fresh PASS and plan merge

#### Scenario: Stale review after plan merge

- **WHEN** a valid record has `planPr` merged and canonical spec review becomes stale or findings
- **THEN** Review stays done and Apply stays active as a milestone with a warning, the Host denies
  managed implementation mutations until fresh PASS, and the current PASS opens Apply again

#### Scenario: Overlay cannot substitute for canonical PASS

- **WHEN** canonical admission is not PASS and the session has an unavailable, draft, cancelled or
  reviewing overlay
- **THEN** the Host still denies managed implementation mutations; the overlay changes only that
  session's contextual actions and never another session's admission or a confirmed milestone

#### Scenario: Resumed plan PR merge requirement

- **WHEN** a valid record's plan PR is merged but an implementation PR is already open
- **THEN** the merged plan PR still satisfies the Host Apply admission; later stale integration is
  a warning under Verify and never closes Apply again

#### Scenario: Plan review becomes stale after opening PR

- **WHEN** a plan edit after PASS stales spec review while `planPr` is open or merged
- **THEN** the Host's next admission check denies implementation writes until fresh PASS, while the
  confirmed PR milestone stays recorded
