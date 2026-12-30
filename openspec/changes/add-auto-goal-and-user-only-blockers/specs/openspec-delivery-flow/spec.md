# Spec Delta

## REMOVED Requirements

### Requirement: Blocking review findings

**Reason**: The old wording called every defect a blocking finding and blurred review findings with user-only blockers.

**Migration**: Use `Review findings and verdicts` and `Must-fix finding scope`; reviews return `PASS` or `FINDINGS`.

### Requirement: Review repair and re-review loop

**Reason**: The repair loop wording used blocker classes and sent repeated findings to the user without checking for a user-only decision.

**Migration**: Use `Review repair and finding re-review`; repeated findings return to design and involve the user only for a user-only decision.

## ADDED Requirements

### Requirement: Review findings and verdicts

A review SHALL return PASS or FINDINGS. Each finding SHALL name its location, concrete failure or contradiction, and required repair. A finding SHALL be classified as must-fix or optional. Finding labels MUST NOT be called blockers unless the defect itself is a user-only dependency.

#### Scenario: Must-fix conformance gap

- **WHEN** an approved requirement or scenario has no implementation or check evidence
- **THEN** the verdict is FINDINGS and the gap prevents PASS even when its severity is P1

#### Scenario: Optional style suggestion

- **WHEN** a reviewer proposes only a stylistic rewrite or optional simplification
- **THEN** the suggestion is recorded as optional and does not prevent PASS

#### Scenario: Review finding is work

- **WHEN** a reviewer returns a defect in code, tests, design, or verification
- **THEN** the finding is recorded as must-fix work and not as a user-only blocker

### Requirement: Must-fix finding scope

MUST-FIX findings cover contradiction of the request, approved goal, design, requirement, or scenario; a conformance gap; missing verification; a broken contract; or a data, security, or privacy risk. Conformance gaps are must-fix regardless of P0/P1 severity. Style and optional simplification comments MUST NOT be must-fix.

#### Scenario: Conformance gap is must-fix

- **WHEN** an approved requirement has no implementation or check evidence
- **THEN** the finding is must-fix and prevents PASS even when its severity is P1

#### Scenario: Style comment stays optional

- **WHEN** a reviewer proposes only a stylistic rewrite or optional simplification
- **THEN** the finding is optional and does not prevent PASS

#### Scenario: Broken contract is must-fix

- **WHEN** the reviewed change contradicts a pinned interface, approved value, or supported behavior contract
- **THEN** the finding is must-fix

### Requirement: Review repair and finding re-review

After FINDINGS the author SHALL repair the cause. A later reviewer SHALL receive changed inputs and prior findings and MUST NOT review unchanged inputs. Reuse the same reviewer context when supported; a fresh non-author session is acceptable. After two rounds of the same finding class, work SHALL return to design and involve the user only for a user-only decision. No cap grants PASS.

#### Scenario: Repair before re-review

- **WHEN** a review returns FINDINGS and the author repairs the cause
- **THEN** the same reviewer checks the repairs and prior findings, and no unchanged review is run

#### Scenario: Repeated same-class finding

- **WHEN** the same finding class survives two repair rounds
- **THEN** the plan or implementation returns to design rather than starting another identical round
- **AND** the user is involved only when the remaining decision needs the user's direct action, knowledge, or authority

#### Scenario: No PASS without repair

- **WHEN** the author asks for another review without changing the finding inputs
- **THEN** the prior FINDINGS remains authoritative and no new review round starts
