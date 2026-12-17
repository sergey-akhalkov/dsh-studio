# Design

## Context

The repository supports concurrent implementation lanes, portable task approvals, workspace-local
integration evidence and managed merge authorization. The current orchestration model still places
much of the responsibility for multiple independent changes on a single root session.

The December 2026 investigation found 15 active changes with 549 tasks, 480 checked tasks and
69 unchecked tasks. No additional change had been archived after December 12. Seven active changes
mentioned Workflows tests, six mentioned Backlog implementation files, and several shared generated
setup output.

Of 483 workflow runs created since December 12, 192 were cancelled and 63 were interrupted.
108 cancellations followed a Host restart and replacement review round. Across 38 root sessions,
approximately 9,000 tool calls included 915 edit, write or patch calls. These observations motivate
change-level ownership and recovery. They do not establish that every cancellation or coordination
call was wasted.

Two existing changes supply the underlying mechanisms.

| Existing change | Mechanisms reused |
| --- | --- |
| `add-continuous-parallel-execution` | Execution registration, assignments, scheduler, resource reservations, continuation, worker handoff and review submission |
| `review-changes-before-merge` | Canonical change workspace, integration readiness, evidence continuity, conflict obligations and exact-head merge authorization |

Both changes remain independently responsible for their own implementation and acceptance.
This change does not expand their plans or replace their contracts.

The observed Desktop configuration permits delegation depth two and 32 active subagents.
The shipped Workflows configuration limits concurrent repository writing lanes to eight.
Runtime capability and effective limits must be verified for each installation.

## Goals / Non-Goals

### Goals

- Let one root session coordinate all authorized changes without reconstructing each change's
  implementation context.
- Give each change one accountable lead throughout implementation, review, archive and delivery.
- Keep independent changes progressing concurrently while respecting shared capacity and
  dependencies.
- Preserve outstanding obligations and verified progress through interruptions.
- Keep the root responsible for combined verification and authorized integration.
- Reuse existing Workflows and OpenSpec evidence as the source of truth.

### Non-Goals

- A replacement execution scheduler, review engine, approval format or archive mechanism.
- Changes to review severity, P0 acceptance, reviewer eligibility or review-round policy.
- Automatic resolution of Git conflicts or semantic incompatibilities.
- Unrestricted nested delegation or transfer of root-only authority.
- Copying workspace-local `.dsh` records between worktrees.
- Bypassing task, spec, integration, archive, merge or owner authorization gates.
- A new GitHub pull request requirement or interception of unmanaged Git operations.
- A new dashboard or standalone orchestration service.

Interface scope is limited to existing status and checkpoint surfaces. `mockup: none`.

## Decisions

### D1. Assign one durable Change Lead per authorized change

The root registers the authorized set of changes through the existing execution mechanism.
For each change, resolve or create its dedicated branch and canonical worktree and establish
one Change Lead assignment.

The assignment binds the repository identity, change name, canonical workspace, branch,
owning root execution and current lead generation. The logical assignment survives replacement
of the physical child session.

Use the following delegation hierarchy.

| Depth | Role | Responsibility |
| --- | --- | --- |
| 0 | Root | Authorized scope, shared capacity, dependencies, batch verification, integration and final completion |
| 1 | Change Lead | Complete delivery of one assigned change |
| 2 | Worker or reviewer | Scoped implementation, assessment or independent review |

The Change Lead coordinates implementation workers in subordinate lane worktrees when parallel
writes require isolation. It accepts verified handoffs, owns task ticks, requests independent
reviews and resolves findings within its change.

The Host recognizes delegated lead authority explicitly. A worker cannot obtain lead authority
from its name, prompt, branch or self-reported role. A Change Lead cannot authorize its own merge
into the target, expand the owner's scope, grant owner approval or operate another change.

Reuse the authenticated assignment and lead-continuation mechanisms. Apply lead-exclusive operations
to the recorded accountable lead for the assigned change without granting unrelated root privileges.

**Alternative considered.** Keeping all change ownership on the root avoids nested delegation,
but preserves the central coordination bottleneck and makes every lane handoff depend on root
attention.

### D2. Share capacity across the complete execution tree

Use the existing scheduler and reservation registry for both runtime and repository resources.

Account for all active Change Leads, workers, reviewers, assessment agents and existing descendants
against the effective shared runtime limit. Account for all concurrent writing lanes against the
repository-wide writing limit, including direct writes performed by Change Leads.

For the observed configuration, the upper bounds are 32 active subagents and eight writing lanes.
Neither limit is multiplied by the number of changes.

Preserve the existing assessment and review headroom. Prefer work that releases another dependency,
finishes a nearly completed change or services an outstanding review obligation. Retain the existing
fairness and reassessment behavior for other eligible work.

An assigned change may remain resumable without holding an active child slot. Persist its obligations
before releasing the physical session. Reuse an existing compatible session where supported.
Count capacity as released only after the runtime confirms release.

When nested delegation or safe resumption is unavailable, expose the capability gap and retain
the existing supported manual orchestration path. Never advertise successful managed delegation
without runtime evidence.

**Alternative considered.** Giving every lead a private worker pool would oversubscribe shared
runtime resources and allow implementation fan-out to starve reviews.

### D3. Schedule dependencies at the smallest required boundary

Represent explicit dependencies between changes using the existing execution inventory and
dependency mechanism. Record the required predecessor, the prerequisite being awaited and,
where implementation depends on another branch, the stable parent revision.

Distinguish three conditions.

| Dependency | Required evidence |
| --- | --- |
| Contract | The required interface or specification is committed and available |
| Implementation | The required parent implementation exists at an identified revision |
| Completion | The required parent archive or accepted main specification exists |

Allow all work whose inputs are available. Hold only operations that require unmet prerequisites.

For example, `add-backlog-automation` supplies contracts used by daily release, dependency updates,
performance tuning and tokenomics. Their leads may implement independent functionality against
a stable parent revision. A child requiring the accepted `backlog-automation` main specification
must wait for that specific prerequisite before completing its dependent synchronization.

When a parent revision changes, identify affected consumers, refresh their inputs and reapply
existing verification and review freshness rules. Do not silently include unreviewed parent work
in a child's delivery.

Detect missing predecessors and dependency cycles. Expose a bounded actionable blocker while
unaffected changes continue.

**Alternative considered.** Starting every change from the same initial main revision without
dependency tracking increases incompatible implementations. Serializing complete parent and child
changes discards valid parallel work.

### D4. Make change completion the lead's responsibility

Each Change Lead uses its canonical worktree throughout delivery.

1. Establish the current plan, accepted scope and required dependencies.
2. Dispatch eligible implementation lanes and collect their verified handoffs.
3. Tick completed tasks through the authorized lead path.
4. Obtain current committed portable task approvals and handle review findings.
5. Assemble every delivered lane into the change branch.
6. Submit the prepared revision for shared verification when a batch gate is required.
7. Complete the remaining verification tasks and their approvals.
8. Obtain current whole-spec and integration PASS through existing Workflows mechanisms.
9. Synchronize reviewed delta specifications and archive through the existing archive gate.
10. Report the archived candidate and its authoritative workspace to the root.

The existing readiness evaluator remains responsible for deciding whether integration review
can begin. A lead's progress message cannot replace that decision.

A lead retains responsibility after reporting readiness. Conflicts, failed verification or stale
evidence return to the same logical owner.

**Alternative considered.** Transferring integration review and archive to the root would require
the root to reconstruct change-specific context and would complicate workspace-local evidence
ownership.

### D5. Separate prepared revisions from merge-ready changes

The root integration queue distinguishes two delivery milestones.

| Milestone | Meaning |
| --- | --- |
| Prepared for verification | Implementation and applicable preliminary checks are complete, with remaining work limited to identified verification and dependent completion obligations |
| Ready for merge | All required tasks, approvals, reviews, synchronization and archive are complete, subject to current merge authorization |

This distinction avoids a circular dependency between a final `pnpm check` task and the requirement
that every task be checked before integration review.

The root selects compatible prepared revisions and assembles a temporary integration candidate
without updating the target branch. Record the target base, ordered candidate heads, resulting
integration revision and verification outcome.

Run one full `pnpm check` on that frozen revision with the configured worker pool and no live
reviews that the build could interrupt. Run the existing additional validators required by the
participating changes. Independent work outside the affected build and review resources may
continue.

A successful result satisfies only the covered verification obligations. Each lead verifies
coverage before ticking its remaining tasks and obtaining their approvals.

Subsequent task approvals, verified archive transitions and other permitted administrative changes
must preserve the tested implementation. Reconcile generated output and shared specification changes
before integration. If final assembly changes tested implementation or verification inputs, prepare
and verify a replacement candidate.

A failed batch identifies the affected change or interaction where evidence permits. Return the
failure to the responsible leads. A reduced compatible batch may proceed after its own successful
verification.

**Alternative considered.** Running a full gate independently for every change duplicates expensive
work and increases contention. Waiting for all authorized changes before any verification creates
an unnecessary global barrier.

### D6. Keep merge authority at the root

The root treats readiness messages as notifications. Before delivery, independently verify
the canonical workspace, candidate identity, completed plan, committed task approvals, current
review evidence, verified archive transition, dependency satisfaction and batch coverage.

Use the existing service immediately before every managed merge.

`workflowsMergeGate.authorize({workspace, change, branch, base})`

The workspace is the canonical change worktree containing the local integration evidence.
The branch and base must resolve to the exact heads being authorized.

Serialize target updates. After an earlier merge advances the target, evaluate the next candidate
against the new base. Reuse existing PASS evidence only through verified clean transitions allowed
by the merge gate.

A moved head, missing evidence, incompatible batch result or failed authorization prevents the
merge. Record conflicts using the existing conflict obligation mechanism and return the change
to its lead. A resolved conflict or subsequent implementation edit requires fresh covering review
before another authorization attempt.

The root may process independent ready changes while another lead repairs a conflict.

**Alternative considered.** Accepting a lead's completion message or copying its local integration
record into the target would bypass authoritative evidence and weaken revision binding.

### D7. Recover ownership and obligations before resuming execution

Persist orchestration state through the existing authenticated execution registry and checkpoint
mechanisms. Retain the logical lead identity, generation, canonical worktree, branch, dependency
revisions, outstanding handoffs, review obligations and integration queue position.

On pause, restart, child loss or context exhaustion, reconcile persisted state with actual Git
heads, live runtime occupants, existing review records and completed operations before resuming.

Reuse a verified compatible lead or appoint a replacement under a new generation. Reject stale
handoffs and prevent simultaneous writing ownership by old and replacement sessions. An interrupted
operation with an uncertain outcome requires reconciliation before retry.

A user stop prevents new admissions and invalidates pending continuation authority under the
existing cancellation rules. Resumption requires valid authorization.

Expose bounded status through existing surfaces, including total changes, current phase,
accountable lead, active or waiting state, unmet dependency, review state, integration readiness
and the next actionable blocker. Detailed records remain in their owning workspace.

**Alternative considered.** Reconstructing the portfolio from chat summaries after every interruption
loses authoritative ownership and risks duplicate execution.

## Risks / Trade-offs

| Risk | Mitigation |
| --- | --- |
| Nested agents exhaust the shared child pool | Account for the full execution tree and preserve review and assessment capacity |
| Many waiting leads occupy all runtime slots | Persist obligations and release only confirmed inactive sessions |
| Multiple changes update overlapping source or generated files | Coordinate shared resources and verify the assembled integration candidate |
| A parent revision changes after dependent implementation | Pin prerequisite revisions and refresh affected consumers |
| A stale lead continues after reassignment | Bind writes and handoffs to the current assignment generation |
| A successful isolated review misses a cross-change regression | Require combined verification of the delivered implementation |
| Archive changes invalidate earlier verification | Verify permitted transitions and rebuild the candidate when covered inputs change |
| A Host restart leaves incomplete operations | Reconcile existing evidence and runtime ownership before resuming |
| A root receives excessive execution detail | Project bounded change-level status and escalate only actionable decisions |
| Existing underlying mechanisms remain incomplete | Exercise their actual interfaces and fail closed when required capabilities are unavailable |

## Migration Plan

1. Reuse the existing execution registry and introduce change-level assignments without rewriting
   existing task approvals or local review records.
2. Verify nested delegation, effective child capacity, change-scoped lead authority and recovery
   in an isolated runtime before enabling managed hierarchical execution.
3. Allow adoption of existing authorized changes after reconciling their canonical worktrees,
   branch heads, obligations and current evidence.
4. Preserve ordinary single-change execution and existing manual orchestration when hierarchical
   execution is unavailable.
5. Validate delivery through the generated portable setup without embedding machine-local profile
   settings or modifying an installed Desktop profile.
6. On rollback, stop new hierarchical admissions, preserve existing evidence and outstanding
   obligations, and return control to the supported execution path.
