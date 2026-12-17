## Purpose

Enable hierarchical ownership of independent OpenSpec changes through accountable Change Leads while preserving existing review, archive, dependency and merge authority.

## ADDED Requirements

### Requirement: Accountable Change Lead assignment

The system SHALL establish one accountable Change Lead for each authorized OpenSpec change, bound to its owning root execution, canonical change worktree, branch and current assignment generation. Independent changes SHALL be eligible for concurrent execution without requiring another change to finish.

#### Scenario: Multiple authorized changes

- **WHEN** the root receives an authorized request covering multiple independent changes
- **THEN** the system establishes a distinct accountable lead assignment for each change
- **AND** each assignment identifies its canonical branch and worktree
- **AND** eligible changes may progress concurrently

#### Scenario: Existing change worktree

- **WHEN** an authorized change already has a verified canonical worktree and branch
- **THEN** the system reuses that workspace and reconciles its existing progress
- **AND** it does not create a competing writing owner

#### Scenario: Conflicting ownership

- **WHEN** a second active assignment attempts to claim the same change
- **THEN** the system refuses conflicting ownership
- **AND** it reports the existing accountable assignment

### Requirement: Scoped hierarchical delegation

The system SHALL support a root at depth zero, a Change Lead at depth one and subordinate workers or reviewers at depth two when the runtime permits it. The Change Lead SHALL have lead authority only for its assigned change. Root-only decisions and independent reviewer authority SHALL remain outside that delegation.

#### Scenario: Change Lead dispatches subordinate work

- **WHEN** the runtime supports the required depth and a Change Lead has eligible independent lanes
- **THEN** the Change Lead can dispatch scoped subordinate workers
- **AND** it can request independent reviews through the existing review authority

#### Scenario: Unauthorized lead operation

- **WHEN** a worker attempts to tick tasks as a lead or a Change Lead attempts to control another change, authorize its own target merge or grant owner approval
- **THEN** the system refuses the unauthorized operation
- **AND** the existing authority remains unchanged

#### Scenario: Nested delegation is unavailable

- **WHEN** the effective runtime cannot support the required delegation hierarchy
- **THEN** the system reports the missing capability
- **AND** it preserves outstanding obligations and the supported manual execution path
- **AND** it does not report successful nested execution

### Requirement: Shared execution capacity

The system SHALL allocate runtime and repository writing capacity across participating changes using the existing shared scheduler and reservations. It SHALL count active descendants against the effective runtime limit, respect the repository writing ceiling and preserve capacity for required reviews and assessment.

#### Scenario: Concurrent leads compete for capacity

- **WHEN** fifteen changes are assigned under a runtime limit of 32 active subagents and a repository ceiling of eight writing lanes
- **THEN** the execution tree never exceeds 32 active subagents
- **AND** participating changes collectively never exceed eight writing lanes
- **AND** required review and assessment capacity remains available

#### Scenario: A waiting lead releases capacity

- **WHEN** a Change Lead has no runnable work and its outstanding obligations can be durably preserved
- **THEN** the system may release its physical session after confirming inactivity
- **AND** released capacity becomes available to eligible work
- **AND** the logical change assignment remains recoverable

#### Scenario: Capacity becomes available

- **WHEN** a worker or reviewer finishes while another eligible change is waiting for capacity
- **THEN** the scheduler reconsiders eligible waiting work without requiring completion of the current wave
- **AND** it preserves existing fairness and ownership constraints

### Requirement: Dependency-aware change scheduling

The system SHALL distinguish contract, implementation and completion prerequisites between changes. It SHALL allow work with available inputs to proceed and defer only operations that require unmet prerequisites. A dependency on another change's implementation SHALL identify the revision supplying that implementation.

#### Scenario: Child implementation proceeds against a stable parent revision

- **WHEN** a parent change supplies a committed contract and stable implementation revision
- **AND** a dependent change has work that can use those inputs
- **THEN** the dependent Change Lead may proceed against the identified revision
- **AND** the parent may continue its remaining independent work

#### Scenario: Parent archive is required

- **WHEN** a dependent change requires the parent archive and accepted main specification
- **AND** either prerequisite is missing
- **THEN** the system defers the dependent completion operation
- **AND** it preserves the child's completed independent work
- **AND** it reconsiders the operation when the prerequisite becomes available

#### Scenario: Parent revision changes

- **WHEN** a parent changes an implementation input used by a dependent change
- **THEN** the system identifies the affected consumer and requires reconciliation of the new input
- **AND** existing verification and review freshness rules apply before delivery

#### Scenario: Dependency cannot be resolved

- **WHEN** a prerequisite is missing or a dependency cycle prevents progress
- **THEN** the system reports the affected changes and unresolved prerequisite
- **AND** unrelated eligible changes continue

### Requirement: Change Lead delivery lifecycle

The Change Lead SHALL own assembly, task completion, review handoffs, applicable verification, integration review, specification synchronization and archive for its assigned change. It SHALL use the existing Workflows and OpenSpec gates in the canonical change workspace before reporting the change ready for merge.

#### Scenario: Successful change delivery

- **WHEN** all dispatched lane handoffs are verified and included in the change branch
- **AND** all required tasks, approvals, dependencies and verification obligations are satisfied
- **THEN** the Change Lead obtains the required current integration PASS
- **AND** it synchronizes the reviewed delta specifications and archives through the existing gate
- **AND** it reports the archived candidate and canonical workspace to the root

#### Scenario: Required approval is missing

- **WHEN** all tasks are checked but a required committed task approval or current whole-spec PASS is missing
- **THEN** the Change Lead retains the unresolved review obligation
- **AND** it cannot report the change ready for merge

#### Scenario: Review returns blocking findings

- **WHEN** an independent review returns a blocking finding
- **THEN** the accountable Change Lead receives the finding and remains responsible for its resolution
- **AND** existing review severity and repair rules govern further work
- **AND** independent changes remain eligible to progress

#### Scenario: Concurrent integration reviews

- **WHEN** two independent changes satisfy their respective integration readiness checks
- **THEN** their Change Leads may obtain integration reviews concurrently in their own canonical workspaces
- **AND** neither review requires the other change to complete first

### Requirement: Durable Change Lead recovery

The system SHALL preserve logical Change Lead ownership, outstanding work, dependency revisions, handoffs, review obligations and integration state across interruption. It SHALL reconcile authoritative evidence and actual runtime ownership before resuming or replacing a lead, preventing duplicate writes and stale completion.

#### Scenario: Host restart during delivery

- **WHEN** the Host restarts while a Change Lead has active or unsettled obligations
- **THEN** the system reconciles persisted assignments, Git state, runtime occupants and existing review evidence
- **AND** verified completed operations remain recognized
- **AND** unresolved operations remain outstanding

#### Scenario: Child loss or context exhaustion

- **WHEN** the original Change Lead cannot continue
- **THEN** the system may assign a replacement after confirming the prior writing owner is inactive
- **AND** the replacement inherits the verified logical assignment under a new generation
- **AND** stale operations from the previous generation cannot advance the change

#### Scenario: Uncertain operation outcome

- **WHEN** an interruption occurs after an operation may have completed but before its acknowledgement was recorded
- **THEN** the system verifies the actual outcome before attempting that operation again
- **AND** ambiguous evidence prevents duplicate execution

#### Scenario: Owner stops execution

- **WHEN** the owner stops the root execution
- **THEN** the system prevents new subordinate admissions and unauthorized continuations
- **AND** it preserves outstanding obligations for an authorized future resume

### Requirement: Root-owned integration batches

The system SHALL distinguish prepared revisions awaiting shared verification from archived candidates ready for merge. The root SHALL group compatible prepared revisions, freeze the integration candidate and obtain one full configured-pool `pnpm check` result per batch, applying that result only to covered verification inputs.

#### Scenario: Compatible revisions share a full gate

- **WHEN** multiple compatible changes have completed their preliminary work and require a shared full gate
- **THEN** the root records the target base, participating heads and frozen integration revision
- **AND** it obtains one full `pnpm check` result with the configured worker pool and no live reviews that the build could interrupt
- **AND** each Change Lead may use the successful result for its covered verification obligations

#### Scenario: Another change is still implementing

- **WHEN** a compatible integration batch is ready while another authorized change still has implementation work
- **THEN** the root may verify the ready batch without waiting for the unfinished change

#### Scenario: Combined verification fails

- **WHEN** the assembled integration candidate fails verification
- **THEN** the root returns the failure and relevant revision evidence to the responsible Change Leads
- **AND** the failed result cannot satisfy a completion obligation
- **AND** another compatible batch may proceed after its own successful verification

#### Scenario: Verified inputs change

- **WHEN** the final candidate introduces implementation or verification inputs outside the successful batch coverage
- **THEN** the system requires a replacement verified integration candidate
- **AND** a previous successful result cannot authorize the uncovered inputs

### Requirement: Verified root integration

The root SHALL independently verify authoritative change readiness and batch coverage. Immediately before each managed merge it MUST obtain existing Workflows merge authorization for the exact change workspace, branch and base heads. A lead message alone SHALL never authorize a target update.

#### Scenario: Authorized archived candidate

- **WHEN** the root receives a completed change with current evidence and verified batch coverage
- **THEN** it requests `workflowsMergeGate.authorize({workspace, change, branch, base})` using the canonical change workspace
- **AND** it integrates only the exact authorized branch and base heads
- **AND** it verifies the resulting target update

#### Scenario: Target head advances

- **WHEN** another merge advances the target before the candidate is integrated
- **THEN** the root obtains a new authorization against the current exact heads
- **AND** existing integration PASS evidence is reusable only through verified clean transitions
- **AND** the previous authorization cannot update the moved target

#### Scenario: Conflict requires repair

- **WHEN** a managed merge encounters a conflict
- **THEN** the existing durable conflict obligation is preserved
- **AND** the root returns the conflict to the accountable Change Lead
- **AND** a fresh covering integration review is required after resolution before another authorization

#### Scenario: Implementation changes after approval

- **WHEN** a Change Lead or another writer changes reviewed implementation after integration PASS
- **THEN** the root refuses delivery until the existing review and verification requirements cover the new implementation

#### Scenario: Local evidence is unavailable

- **WHEN** a lead reports completion but authoritative integration evidence is missing, stale or unreadable in the canonical workspace
- **THEN** the root refuses the managed merge
- **AND** it does not substitute a copied local record or a textual completion claim

### Requirement: Bounded portfolio progress and completion

The system SHALL expose bounded progress for the authorized changes through existing execution status and checkpoint surfaces. Root completion SHALL require verified delivery of every required change and satisfaction of all remaining root obligations.

#### Scenario: Root inspects concurrent changes

- **WHEN** the root requests execution status for a portfolio of changes
- **THEN** the response identifies aggregate progress and bounded change-level entries
- **AND** each entry identifies its phase, accountable lead, readiness and next actionable blocker where applicable
- **AND** omitted entries remain discoverable without loading every worker transcript

#### Scenario: Outstanding delivery prevents completion

- **WHEN** any required change remains blocked, unverified, unarchived or unmerged
- **THEN** the root cannot report the authorized portfolio complete
- **AND** the unresolved delivery obligation remains visible

#### Scenario: All authorized changes are delivered

- **WHEN** every required change has been verified, archived and integrated into the target
- **AND** all remaining authorized root obligations are satisfied
- **THEN** the root may report completion with the delivered change identities and target revision
