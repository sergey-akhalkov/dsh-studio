## MODIFIED Requirements

### Requirement: Approval evidence is portable

The task approval evidence SHALL be the committed `reviews/<taskId>.json` records inside the
change. It MUST be sufficient without the local `.dsh` state, so a fresh clone or a worktree
that merged the change can be audited. The records MUST NOT contain the reviewing session,
run id, machine paths, or credentials. Integration review evidence SHALL remain local to the
change worktree and MUST NOT be committed or substituted for a portable task approval.
A successful task approval audit MUST NOT grant managed merge authorization.

#### Scenario: Fresh clone

- **WHEN** a fresh clone contains the committed review records and no `.dsh` directory
- **THEN** the audit accepts the approved tasks without asking for a re-review

#### Scenario: Worktree review

- **WHEN** a task review runs in a worktree and its branch with the change's review records is merged
- **THEN** the approval travels with the change and is visible to the main workspace's audit

#### Scenario: Local state lost

- **WHEN** the local `.dsh` delegation state is deleted
- **THEN** the committed review records still approve the tasks they cover

#### Scenario: Lane approvals reach the change branch

- **WHEN** independently reviewed lanes merge their committed task approvals into the change branch
- **THEN** the change worktree can establish task coverage without importing the lane worktrees' local review records

#### Scenario: Integration evidence stays local

- **WHEN** the change worktree receives an integration `PASS` and commits its archive
- **THEN** the committed change contains its portable task approvals and no integration approval or local merge state

#### Scenario: A portable audit cannot authorize integration

- **WHEN** a fresh checkout passes the task approval audit but has no local integration `PASS` covering the change
- **THEN** the task audit succeeds and managed merge authorization remains unavailable in that checkout

#### Scenario: Local integration evidence cannot approve a task

- **WHEN** the change has a current local integration `PASS` but a checked task lacks its portable approval
- **THEN** the task remains unapproved and the audit reports the missing task approval

### Requirement: Change-level review coverage

Approval SHALL be computed over every checked task in `tasks.md`, independent of session
attribution. A checked task is approved only by a matching portable task-review PASS.
`ERROR`, `FINDINGS`, a missing or malformed record, and a checked line that does not parse as
a numbered task are not approved. Unchecked tasks are reported but not required by the task
approval audit. Integration readiness SHALL additionally require a non-empty fully checked
plan and committed portable approval for every task in the assembled change branch. The
existing task identity, reviewer binding, and approval validation rules MUST apply.

#### Scenario: A shell tick

- **WHEN** a session changes `tasks.md` through a shell command and no task id is attributed
- **THEN** the checked task still requires a portable PASS before archive

#### Scenario: A foreign session PASS

- **WHEN** another session wrote the portable PASS for a checked task
- **THEN** the coverage accepts that task

#### Scenario: Malformed record

- **WHEN** a portable record for a checked task is unreadable or malformed
- **THEN** the task is unapproved and the status names the malformed record

#### Scenario: Complete coverage permits integration readiness

- **WHEN** every numbered task is checked and every matching portable `PASS` is committed on the assembled change branch
- **THEN** the task approval prerequisite for integration review is satisfied regardless of which lane or session produced each approval

#### Scenario: Uncommitted approval is insufficient

- **WHEN** a matching portable approval exists only as an uncommitted file or only on an unmerged lane branch
- **THEN** the assembled change does not satisfy the task approval prerequisite for integration review

#### Scenario: Task text changes after approval

- **WHEN** an approved task's text changes and its former record no longer matches the current task identity
- **THEN** integration readiness is withheld until a matching portable `PASS` is committed

#### Scenario: Reviewer binding is preserved

- **WHEN** the repository declares a reviewer provider or model and a portable record fails that binding
- **THEN** the task approval audit and integration readiness both treat that task as unapproved

#### Scenario: Unchecked work is still reported

- **WHEN** every checked task is approved but at least one numbered task remains unchecked
- **THEN** the task approval audit reports the unchecked work without an approval failure and integration review remains ineligible

#### Scenario: Existing audit commands remain portable

- **WHEN** the change, full, pushed-range, or staged approval audit runs without workspace-local integration evidence
- **THEN** each audit applies its existing task approval rules without requiring an integration record or changing its historical exceptions
