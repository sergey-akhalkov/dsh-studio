# Spec Delta

## REMOVED Requirements

### Requirement: Continuity supervision boundary

**Reason**: One controller replaces supervision of a separate goal-round driver.

**Migration**: Route automatic goal starts and continuation decisions through the Goal Controller.

### Requirement: Active disarmed goal reconciliation

**Reason**: Process-local activation cannot represent a durable execution obligation.

**Migration**: Reconcile unfinished goals from authoritative session state regardless of activation.

### Requirement: Restart policy

**Reason**: Restart recovery is part of ordinary goal execution.

**Migration**: Rediscover saved unfinished goals and honor durable owner decisions.

### Requirement: Goal-round hook abort pause prevention

**Reason**: Hook failures no longer require a race against stock driver settlement.

**Migration**: Classify the interruption and retry or diagnose unless the owner stopped execution.

### Requirement: Reset at the round cap

**Reason**: A reset at a technical limit still leaves an execution obligation.

**Migration**: Manage the technical limit and change strategy within owner constraints.

### Requirement: Bounded round-cap extension

**Reason**: An extension budget can strand a reachable goal.

**Migration**: Manage technical round limits automatically without a terminal extension count.

### Requirement: User abort policy

**Reason**: An ordinary message cannot establish owner intent to resume a stopped goal.

**Migration**: Persist goal Stop until explicit owner resume.

### Requirement: Terminal hook and infrastructure stop suppression

**Reason**: Infrastructure and hook failures have no terminal stop policy in the controller.

**Migration**: Use automatic recovery, bounded backoff and diagnosis.

### Requirement: Explicit user and model stop preservation

**Reason**: Owner controls and model reports have different authority.

**Migration**: Honor explicit owner controls and validate model completion and blocker proposals.

### Requirement: Visible bounded notices

**Reason**: Supervisor budget and withholding notices no longer describe goal execution.

**Migration**: Project the controller's durable execution state, next attempt and next action through the read-only `goalController.status()` service, and project validated required owner action through the Goal Service `blockedReason.message`. Stock `/goal` continues to show phase, blocker message, rounds and activation; a native next-attempt line requires a DSH command-status extension. Goal-continuity remains mounted with `supervise: false` only for `work_checkpoint` and lane lifecycle gates (see work-checkpoints delta).

### Requirement: Bounded automatic continuation

**Reason**: Internal budgets cannot terminate an accepted execution obligation.

**Migration**: Bound retry frequency, change ineffective strategies and honor explicit owner limits.

### Requirement: Composition and off switch

**Reason**: The supervisor and its reviewer preset no longer provide the goal execution stack.

**Migration**: Use the exclusive controller composition and restore the prior stack by version downgrade.

### Requirement: Block review gate

**Reason**: Controller validation replaces the mandatory blocker review gate.

**Migration**: Submit evidence-backed blocker proposals to the controller.

### Requirement: Block review eligibility

**Reason**: A round threshold cannot establish an owner-only dependency.

**Migration**: Validate current blocker evidence regardless of the number of completed rounds.

### Requirement: Read-only review execution

**Reason**: The dedicated supervisor blocker reviewer is retired.

**Migration**: Retire its reviewer-specific execution path and retain applicable Workflows evidence checks.

### Requirement: Independent blocker review

**Reason**: An independent opinion alone cannot justify waiting for the owner.

**Migration**: Use optional independent checks as supporting evidence and evaluate authorized alternatives.

### Requirement: Block review verdict

**Reason**: A binary reviewer verdict cannot determine goal execution state.

**Migration**: Return a validated owner action or a concrete next step through the controller.

### Requirement: Block review record and reuse

**Reason**: Cached review verdicts can outlive the evidence supporting them.

**Migration**: Validate dependencies against current evidence for the current goal revision.

### Requirement: Block review exhaustion

**Reason**: Reviewer budgets cannot determine whether owner involvement is necessary.

**Migration**: Retry necessary checks and continue available work without accepting unverified blockers.

### Requirement: Standing grant recognition

**Reason**: Authorization checks must remain effective after the dedicated blocker reviewer is retired.

**Migration**: Check current grant scope before requesting additional authority.

### Requirement: Block review failure policy

**Reason**: An unavailable or failed reviewer cannot establish a blocker.

**Migration**: Retry necessary verification without granting an unverified block.

### Requirement: Block review configuration and off switch

**Reason**: Supervisor review switches and fallback policies no longer control continuation.

**Migration**: Remove reliance on review thresholds, review budgets and unverified allow policies.

### Requirement: Question review gate

**Reason**: Asking a question cannot suspend an unfinished goal by itself.

**Migration**: Continue independent work and validate any owner-only dependency through the controller.

### Requirement: Question review evidence and verdict

**Reason**: Classifying a recommended option cannot establish owner consent.

**Migration**: Use reversible choices within current authority and reserve protected decisions for the owner.

### Requirement: Question review record, reuse, and bound

**Reason**: Question-review caches and counters no longer govern goal execution.

**Migration**: Evaluate actual replies, current authority and remaining dependencies.

### Requirement: Continuation evidence

**Reason**: A fixed checkpoint window can omit relevant progress or necessary work.

**Migration**: Evaluate session history, current artifacts, checkpoint evidence and applicable checks.

### Requirement: Evidence stops automatic continuation

**Reason**: Checkpoint outcomes and pending questions cannot independently stop execution.

**Migration**: Verify completion proposals and evaluate remaining dependencies through the controller.

### Requirement: Continue plan supplies the next action

**Reason**: A recorded plan can be stale or incomplete.

**Migration**: Use its proposed next action when it remains applicable to the current objective.

### Requirement: Unevidenced resume asks for a decision

**Reason**: Missing progress evidence calls for diagnosis.

**Migration**: Inspect actual results and supply a concrete next action without requiring a continuation decision.

### Requirement: No-effect round stop

**Reason**: Read-only investigation may advance the objective without producing writes.

**Migration**: Evaluate actual progress and change ineffective strategies without stopping the goal.

### Requirement: User abort outranks a continuation stop

**Reason**: Owner control takes priority in every controller evaluation.

**Migration**: Cancel current execution and retain the durable owner pause.

### Requirement: Loop-guard reset stops continuation

**Reason**: Loop Guard can interrupt execution but cannot own the next automatic goal round.

**Migration**: Report the reset to the controller for diagnosis or a changed approach.

### Requirement: An earlier stop keeps its own notice

**Reason**: The controller records one authoritative current execution decision.

**Migration**: Expose the controlling reason and preserve explicit owner Stop.

### Requirement: Explicit resume acknowledges an answered decision

**Reason**: Resolving a dependency requires no second acknowledgment.

**Migration**: Re-evaluate the actual answer and remaining dependencies automatically.

### Requirement: Compaction-only recovery

**Reason**: Compaction cannot resolve every execution failure.

**Migration**: Restore context, retry or change the recovery strategy according to current evidence.

### Requirement: Duplicate decision ask guard

**Reason**: The retired supervisor no longer gates question dispatch.

**Migration**: Use existing replies and continue work independent of pending questions.

### Requirement: Assumption policy

**Reason**: Pending status confers no additional authority.

**Migration**: Use authorized reversible means without inferring an owner answer.

### Requirement: Recommended-default assumption eligibility

**Reason**: A recommendation cannot establish owner consent.

**Migration**: Choose a safe reversible default only within existing scope and authority.

### Requirement: Assumption record contents

**Reason**: Execution no longer depends on a local assumption journal.

**Migration**: Leave legacy records untouched and use authoritative session evidence.

### Requirement: Assumption trust

**Reason**: An authenticated default cannot establish that the owner performed a required action.

**Migration**: Verify actual authority and dependency resolution.

### Requirement: Assumption trust across resume and restart

**Reason**: Restart recovery cannot restore assumed consent.

**Migration**: Re-evaluate current permissions, actual replies and remaining work from session evidence.

### Requirement: Armed restart hold

**Reason**: An open question cannot justify a blanket restart hold.

**Migration**: Recover runnable work and validate any remaining owner-only dependency.

### Requirement: Direct-user restart ask

**Reason**: The origin of a question cannot determine the execution state of an unfinished goal.

**Migration**: Apply the same owner-only dependency test after restart.

### Requirement: Assumption merge into the checkpoint

**Reason**: An automatically merged assumption no longer authorizes continuation or protected actions.

**Migration**: Keep checkpoint progress evidence separate from actual owner consent.

### Requirement: Assumption grant revalidation

**Reason**: The supervisor no longer authenticates recommended defaults against local grant records.

**Migration**: Check current authority before acting on a resource and honor any owner revocation.

### Requirement: Assumption epoch binding

**Reason**: Controller revision checks invalidate obsolete execution decisions.

**Migration**: Reassess relevant evidence and dependencies after an objective edit.

### Requirement: Checkpoint goal epoch

**Reason**: Checkpoint metadata cannot independently authorize execution of the current goal.

**Migration**: Reject stale goal evidence and retain applicable Workflows checkpoint validation.

### Requirement: Eligible goal adoption

**Reason**: Creating a goal is a separate policy from continuing an accepted goal.

**Migration**: Use existing goal creation mechanisms and evaluate execution only for an accepted goal.

### Requirement: Idle goal watchdog

**Reason**: A second recovery policy would compete with the controller's scheduling decisions.

**Migration**: Run periodic reconciliation through the same ordered controller policy.

### Requirement: Durable user-stop marker and withholding

**Reason**: Workspace markers and withholding files cannot establish current owner intent.

**Migration**: Preserve confirmed owner controls in session persistence and ignore legacy holds as execution authority.

### Requirement: Autonomy status record

**Reason**: A separate local status journal can diverge from authoritative execution state.

**Migration**: Derive the read-only status projection from the durable execution record reconciled against the session log and Goal Service; keep `/goal` side-effect free and use its existing phase/blocker projection until a command-status extension is available.

### Requirement: Retirement of an obsolete human-answer hold

**Reason**: The controller has no supervisor-managed answer-amendment hold.

**Migration**: Evaluate current dependencies and actual answers without fabricating a reply.

### Requirement: Structured standing grant

**Reason**: A match against a legacy recommended option cannot create permission.

**Migration**: Honor confirmed standing grants within their current scope and require owner consent beyond it.

### Requirement: Owner resume acknowledgment coverage

**Reason**: Explicit resume cannot supply answers to skipped questions.

**Migration**: Resolve only dependencies supported by actual current evidence.

### Requirement: Direct-message decision revocation

**Reason**: The retired assumption mechanism no longer creates decisions requiring message-based revocation.

**Migration**: Apply actual owner corrections without treating unrelated messages as consent or permission to resume.
