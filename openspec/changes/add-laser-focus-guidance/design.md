# Design

## Context

The always-on contract tells the agent how to parallelize lanes, dispatch reviews and pass gates,
but it does not define the active set of changes. A concurrency limit alone does not prevent
fragmented execution: four available workers can rotate across ten unfinished changes while
respecting the same concurrency limit at every instant. The named session history shows the cost:
32 section reviews across eight changes, 32 cancellations, and no delivery.

## Goals / Non-Goals

**Goals**

- Size the active set of authorized changes to the capacity available to finish it.
- Keep the membership of that set stable across checkpoints, handoffs, reviews and integration.
- Direct all useful capacity productively toward the selected set and release independent results
  promptly when authorized; return spare capacity to the set at the first safe handoff when it can
  use that capacity again, never while busy with an active review.
- Preserve every existing review, verification, integration and publication obligation.

**Non-Goals**

- Impose a fixed single-change limit or any other hard-coded change count.
- Change Host `continuousExecution`, review scheduling, gates, or release authorization.
- Add a second always-on section, a skill, or a new tool.
- Cancel valid reviews or lower quality gates to finish sooner.

## Decisions

### 1. Keep a stable set of changes through delivery

Prepend the compressed laser-focus and spare-capacity clause to the first
`## Delegate only to parallelize` bullet:

> Laser focus: pick the minimal set using available capacity, finish same set, release if authorized; use all spare capacity on other ready authorized work; return it at the first safe handoff, not while it is busy with an active review.

Keep `One agent default.` and the rest of the bullet unchanged. The clause lives in the existing
always-on section, not a new one. After the edit the longest rendered policy section stays within
the enforced 6,300-byte and 1,575-estimated-token ceilings.

A concurrency limit alone cannot prevent fragmented execution. Select the smallest set of
authorized changes that uses available capacity productively: a single change whose ready
independent tasks already saturate capacity is that set, even when other executors exist. Keep its
membership stable across checkpoints, handoffs, review rounds and integration. Reassess how the
selected work is executed: change assignments, parallelize newly independent lanes and remove
bottlenecks without repeatedly replacing the changes being advanced.

The always-on contract carries both constraints directly so an ordinary session enforces them
without loading the rationale skill: minimal selection that uses available capacity, and return of
temporarily assigned capacity at the first safe handoff.

### 2. Release completed results promptly

A stable working set does not require a shared release date. Release independently deliverable
results as soon as their required gates pass and publication is authorized. Redirect freed
capacity toward the unfinished members of the selected set. Finish the set before taking on the
next one.

### 3. Separate stable priorities from resource assignments

The selected set defines which changes receive priority through delivery. Resource assignments can
change as implementation, verification, reviews and dependencies progress.

A resource may become temporarily unusable within the selected set while other resources remain
productive there. Waiting for the entire set to be blocked would leave useful execution capacity
idle. A resource may therefore be assigned temporarily to the smallest useful piece of other
ready, authorized work, even while the selected set is progressing.

Give each available resource the highest-priority compatible work it can perform. Prefer the
selected set, then existing temporary assignments, then the smallest additional authorized scope
that can use the resource. Keep the selected set unchanged.

### 4. Return capacity safely

Reassess resource allocation before waits and at existing execution milestones: checkpoints,
handoffs, long-running checks, completions and dependency changes. Return temporarily assigned
capacity when the selected set can use it again, at the earliest safe handoff. A resource busy with
an active review or another running operation is not at a safe handoff: do not interrupt it; return
the resource after that operation finishes.

Preserve completed work, active review lifecycles, resource reservations and verification evidence.
Avoid starting additional temporary work that would delay a known upcoming obligation. Prefer
continuing existing temporary work over opening another change.

### 5. Define utilization through avoidable idle time

A resource is productively available when compatible, authorized work is ready and the resource
can advance it safely. Reserved capacity, genuine dependency waits, conflicting operations and
resources without useful authorized work do not constitute avoidable idle time. Artificial work,
duplicate checks and polling are never required.

Use existing assessment milestones and capacity accounting. This guidance introduces no polling
interval, scheduler limit, utilization quota or new execution mechanism. The existing
`avoidableSlotSeconds` metric in the workflow execution code already expresses this idea for
execution slots.

The principle applies to every execution resource and every cause of waiting. Evaluate
availability against the specific work a resource could advance. A restriction on one operation
can coexist with productive work elsewhere; expanding that restriction beyond its actual scope
creates avoidable idle time. Background jobs, review waits and external dependencies illustrate
the same failure mode. Their operational details belong in examples; the governing rule remains
independent of any particular tool, operation or execution mechanism.

### 6. Preserve execution and review mechanics

Focus applies wherever the agent chooses what work to advance. Existing lane ownership, checkpoint
coverage, review dispatch, review evidence, verification, integration and publication rules
remain in force. The review-capacity guidance favors the selected set only when the agent can
choose what to review next and preserves obligations and evidence outside the set. Valid reviews
are never cancelled merely to rearrange priorities.

This change introduces guidance only. It adds no scheduler limit, configuration field, admission
rule or review cancellation mechanism. The Host scheduler may still distribute an accepted
multi-change scope automatically; constraining it is a separate design.

The skill and `docs/principles.md` explain this rationale: ten ready changes with capacity for four
means choosing four and keeping those same four in focus across checkpoints, implementation,
reviews and integration while the other six stay outside the selected set and can receive
temporary assignments when the selected four cannot use all available capacity. `docs/workflows.md`
defines reassignment steps and compatible-check guidance; `AGENTS.md` keeps the set and reassigns
spare capacity until needed.

## Risks / Trade-offs

- **Scheduler autonomy.** `continuousExecution` can still advance accepted independent changes;
  the wording changes agent decisions, not Host admission or scheduling.
- **Prompt headroom.** The contract sits close to its enforced ceiling; any addition trims existing
  prose first and all three policy renderings stay measured by `budget.test.ts`.
- **Over-correction to a single change.** The guidance deliberately caps work in progress by
  available capacity rather than at one change, and keeps the chosen membership stable.
- **Artificial busywork.** Utilization is measured by zero avoidable idle time, not by keeping
  every slot occupied; reserved capacity, dependency waits and incompatible operations stay idle.
- **Review evidence.** Focus applies when selecting work, before review commitments. Once reviews
  are due, existing dispatch and coverage rules remain untouched.
