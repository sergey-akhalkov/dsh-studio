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

#### Scenario: Managed resume cannot observe capacity

- **WHEN** a runtime adapter is configured and managed resumption or lead replacement is requested while runtime capacity or its observation is unavailable
- **THEN** the system refuses the managed resumption without granting a writing permit
- **AND** the logical assignment and its outstanding obligations are preserved
- **AND** a manual execution path without a configured adapter remains available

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

#### Scenario: Candidate lane checkout is unobserved or has another base

- **WHEN** a candidate lane or worktree has no observed checkout revision
- **THEN** the scheduler does not substitute the pinned or required revision for that observation
- **AND** only work requiring the unverified checkout is blocked
- **AND** when candidate lanes have different observed bases, each lane is evaluated against its own checkout in any iteration order

#### Scenario: Contract and implementation revisions differ

- **WHEN** a parent change has separate confirmed contract and implementation revisions with a Git ancestry relationship
- **THEN** contract consumers are checked against the contract revision and implementation consumers against the implementation revision
- **AND** a descendant revision satisfies a pinned input only through verified Git ancestry
- **AND** changing one revision kind neither invalidates nor creates obligations for the other kind

#### Scenario: Final target is archive or integrate

- **WHEN** a change still requires a parent change's archive and accepted main specification and its execution targets archive or integrate
- **THEN** independent implementation and review work is admitted against contract and implementation inputs
- **AND** only the dependent completion operation is deferred until the prerequisite is satisfied

#### Scenario: Automatic reconciliation before stored evidence

- **WHEN** periodic, event-driven or explicit reconciliation runs after a parent revision moved
- **THEN** reconciliation of dependent inputs runs before stored verification or evidence is used
- **AND** both the periodic and event paths record the required reconciliation and re-verification obligations

#### Scenario: Reconciled input updates the applied dependency revision

- **WHEN** a consumer completes the reconciliation and re-verification obligations for a changed parent input with covering verification evidence
- **THEN** the applied dependency revision is updated atomically with the obligations and evidence in the same registry mutation
- **AND** subsequent scheduling uses the updated applied revision

#### Scenario: Completed operations cannot revive stale verification

- **WHEN** a consumer reports completed reconciliation operations but its stored batch, verification revision or milestone does not cover the changed input
- **THEN** the system rejects the stale verification and requires renewed coverage
- **AND** completed operation identifiers alone never restore the earlier confirmation

#### Scenario: Consumer with mixed inputs

- **WHEN** a consumer depends on two inputs and only one changed
- **THEN** the consumer is classified once as affected
- **AND** it is not also reported as unaffected or already reconciled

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

#### Scenario: Blocking whole-spec specification finding

- **WHEN** a whole-spec spec-review returns a P0 finding
- **THEN** the finding is routed to the responsible Change Lead as a repair obligation
- **AND** the rule, phase, freshness and accountable assignment are validated
- **AND** a PASS with only P1 findings creates no blocking obligation

#### Scenario: Executor completes work for an assigned change

- **WHEN** an executor finishes with a verified handoff for a change that has an active Change Lead
- **THEN** the handoff is delivered to that responsible lead session rather than the root session
- **AND** root-session delivery is used only when no assignment exists

#### Scenario: Replacement lead finishes accepted handoff

- **WHEN** the accountable lead is replaced by a confirmed new generation after accepting a verified handoff
- **THEN** ownership of the handoff, its tick and its reservation transfers to the new generation
- **AND** the new lead can tick tasks and release the handoff while stale generations are refused

#### Scenario: Task review of a verified handoff

- **WHEN** a task-review is requested in a verified handoff worktree confirmed for the current assignment
- **THEN** the task-review is admitted in that worktree
- **AND** whole-spec and integration reviews remain confined to the canonical change workspace

#### Scenario: Concurrent integration reviews

- **WHEN** two independent changes satisfy their respective integration readiness checks
- **THEN** their Change Leads may obtain integration reviews concurrently in their own canonical workspaces
- **AND** neither review requires the other change to complete first

#### Scenario: Exit readiness uses saved handoffs and exact revisions

- **WHEN** the change branch head has moved beyond the verified delivered and ticked revisions
- **THEN** exit and integration readiness evaluate the saved lane handoffs and the exact ticked and verified revisions, never the unverified current head
- **AND** a dispatched lane without a delivered head, a released handoff, a missing lead tick or a revision not included in the assembled candidate blocks readiness

#### Scenario: Assembly with foreign unfinished merge

- **WHEN** the canonical change worktree contains a pre-existing unfinished merge or dirty index
- **THEN** assembly refuses or preserves that state without aborting the foreign merge
- **AND** only a merge started by the current assembly attempt may be aborted

#### Scenario: Archive readiness evidence

- **WHEN** archive readiness is evaluated with a local record from another revision, an outdated digest or a missing required portable approval
- **THEN** the existing archive boundary and archive-transition checks reject the evidence
- **AND** a current integration PASS and all required approvals are required before reporting merge readiness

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

#### Scenario: Batch verification already in flight

- **WHEN** a second verification request arrives for a frozen batch whose verification is already reserved or running
- **THEN** the batch is transitioned from frozen to verifying atomically before the gate starts
- **AND** the second request returns an in-progress result without launching another gate
- **AND** the request count reflects one actual gate run

#### Scenario: Administrative archive after successful batch

- **WHEN** a prepared revision passes batch verification and its branch head later advances through a verified administrative archive transition
- **THEN** coverage is confirmed from the Git history and existing archive-transition verifier
- **AND** the successful batch can authorize the archived candidate without a second gate

#### Scenario: Covered input changes in a base descendant

- **WHEN** the target base advances to a descendant of the tested base and that transition changes a covered verification input, checkpoint, lockfile or generated output
- **THEN** current verification inputs are recomputed from the actual trees
- **AND** the batch coverage is rejected and a replacement batch is required

### Requirement: Verified root integration

The root SHALL independently verify authoritative change readiness and batch coverage. Immediately before each managed merge it MUST obtain existing Workflows merge authorization for the exact change workspace, branch and base heads. A lead message alone SHALL never authorize a target update.

#### Scenario: Authorized archived candidate

- **WHEN** the root receives a completed change with current evidence and verified batch coverage
- **THEN** it requests `workflowsMergeGate.authorize({workspace, change, branch, base})` using the canonical change workspace
- **AND** it integrates only the exact authorized branch and base heads
- **AND** it verifies the resulting target update
- **AND** it verifies both parents of the resulting merge commit against the authorized base and candidate revisions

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

#### Scenario: Queue operation by another session

- **WHEN** a session other than the authenticated owning root session or its accountable assignment attempts a root integration queue operation
- **THEN** the operation is refused without authorizing or merging
- **AND** another portfolio's batches and assignments remain unchanged

#### Scenario: Dependencies re-evaluated before merge

- **WHEN** the root is about to merge a candidate whose dependency is unmet under current facts and revisions
- **THEN** dependencies are evaluated with the existing dependency evaluator immediately before merge
- **AND** the merge is refused with zero merge-authorization calls

#### Scenario: Target checkout is on another branch

- **WHEN** the target worktree's symbolic HEAD does not resolve to the base branch being updated even though the base and current head share a SHA
- **THEN** the integration refuses the merge without updating the wrong branch
- **AND** it requests no merge authorization and leaves the branches unchanged

#### Scenario: Foreign merge state in target worktree

- **WHEN** the target worktree already has an unfinished merge before integration starts
- **THEN** the integration does not abort or modify the pre-existing merge state

#### Scenario: Failures returned to responsible lead

- **WHEN** combined verification fails or integration authorization or merge conflicts
- **THEN** the failure or conflict is persisted as an outstanding obligation on the responsible Change Lead assignment with the reason and exact revisions
- **AND** the failure is returned to that lead while independent candidates remain eligible

#### Scenario: Active review in another canonical lead worktree

- **WHEN** combined verification is requested while an active review runs in a participating Change Lead's canonical worktree
- **THEN** the live review facts from every participating canonical worktree and the target workspace are collected before the gate starts
- **AND** the gate is refused while that review could be interrupted

### Requirement: Bounded portfolio progress and completion

The system SHALL expose bounded progress for the authorized changes through existing execution status and checkpoint surfaces. Root completion SHALL require verified delivery of every required change and satisfaction of all remaining root obligations.

#### Scenario: Root inspects concurrent changes

- **WHEN** the root requests execution status for a portfolio of changes
- **THEN** the response identifies aggregate progress and bounded change-level entries
- **AND** each entry identifies its phase, accountable lead, readiness and next actionable blocker where applicable
- **AND** omitted entries remain discoverable without loading every worker transcript

#### Scenario: Outstanding delivery prevents completion

- **WHEN** any required change remains blocked or unverified, or remains unarchived when its authorized boundary requires archive, or remains unmerged when its authorized boundary requires integration
- **THEN** the root cannot report the authorized portfolio complete
- **AND** the unresolved delivery obligation remains visible

#### Scenario: Authorized implement or archive boundary completes without wider authority

- **WHEN** every required change with an `implement` boundary is implemented and verified, or every required change with an `archive` boundary is also archived, and the root has no integration obligation for them
- **THEN** the root may report the authorized portfolio complete without archiving, merging or requesting merge authorization beyond those boundaries

#### Scenario: All authorized changes are delivered

- **WHEN** every required change has been verified, archived and integrated into the target
- **AND** all remaining authorized root obligations are satisfied
- **THEN** the root may report completion with the delivered change identities and target revision

#### Scenario: Authorized change has no assignment

- **WHEN** the authorized execution covers changes for which no Change Lead assignment or confirmed delivery exists
- **THEN** root completion is refused and the missing assignment is preserved as an unresolved obligation
- **AND** a single delivered assignment never completes a partially assigned portfolio

#### Scenario: Status reveals all authorized changes and blockers

- **WHEN** the root requests status for a fifteen-change portfolio
- **THEN** the response includes the bounded change portfolio with a verifiable offset to discover omitted entries
- **AND** each entry reports its computed unmet dependency and next actionable blocker where applicable

#### Scenario: Neighboring worktree isolation

- **WHEN** a projection or checkpoint is computed for one worktree on a shared registry containing assignments for another worktree
- **THEN** portfolio and checkpoint entries are limited to executions authorized for the requesting worktree
- **AND** neighboring change names, lead identifiers and blockers are not exposed while aggregate load may remain visible

#### Scenario: Host lifecycle wiring and manual fallback

- **WHEN** an authorized root execution is admitted through the Host for changes
- **THEN** the Host evaluates runtime capability and creates durable Change Lead assignments for the authorized changes
- **AND** when nested capability is unavailable it reports the manual fallback without claiming managed delegation
