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
- Direct all useful capacity toward delivering the selected set and release independent results
  promptly when authorized.
- Preserve every existing review, verification, integration and publication obligation.

**Non-Goals**

- Impose a fixed single-change limit or any other hard-coded change count.
- Change Host `continuousExecution`, review scheduling, gates, or release authorization.
- Add a second always-on section, a skill, or a new tool.
- Cancel valid reviews or lower quality gates to finish sooner.

## Decisions

### 1. Keep a stable set of changes through delivery

Prepend four sentences to the first `## Delegate only to parallelize` bullet:

> Laser focus. Pick what capacity allows. Finish the same set. Release if authorized.

Keep the existing `One agent is the default.` sentence and the rest of the bullet unchanged. The
clause lives in the existing always-on section, not a new one. After the edit the longest rendered
policy section stays within the enforced 6,900-byte and 1,725-estimated-token ceilings.

A concurrency limit alone cannot prevent fragmented execution. Select the smallest set of
authorized changes that can use available capacity productively. Keep its membership stable across
checkpoints, handoffs, review rounds and integration. Reassess how the selected work is executed:
change assignments, parallelize newly independent lanes and remove bottlenecks without repeatedly
replacing the changes being advanced.

### 2. Release completed results promptly

A stable working set does not require a shared release date. Release independently deliverable
results as soon as their required gates pass and publication is authorized. Redirect freed
capacity toward the unfinished members of the selected set. Finish the set before taking on the
next one.

### 3. Preserve progress during exceptional diversions

An explicit owner priority change can revise the selection. An external dependency blocking one
member redirects effort toward the others. Only a verified external blocker affecting the entire
set permits a temporary diversion, with preserved progress and obligations, a recorded condition
for resuming, and a return as soon as the selected work can advance.

The skill and `docs/principles.md` explain this rationale: ten ready changes with capacity for four
means choosing four and keeping those same four in focus across checkpoints, implementation,
reviews and integration while the other six stay queued. `docs/workflows.md` defines lanes within
the selected set, and `AGENTS.md` replaces overlapping independent changes with keeping the chosen
set stable through delivery.

### 4. Preserve execution and review mechanics

Focus applies wherever the agent chooses what work to advance. Existing lane ownership, checkpoint
coverage, review dispatch, review evidence, verification, integration and publication rules
remain in force. The review-capacity guidance favors the selected set only when the agent can
choose what to review next and preserves obligations and evidence outside the set. Valid reviews
are never cancelled merely to rearrange priorities.

This change introduces guidance only. It adds no scheduler limit, configuration field, admission
rule or review cancellation mechanism. The Host scheduler may still distribute an accepted
multi-change scope automatically; constraining it is a separate design.

## Risks / Trade-offs

- **Scheduler autonomy.** `continuousExecution` can still advance accepted independent changes;
  the wording changes agent decisions, not Host admission or scheduling.
- **Prompt headroom.** The contract sits close to its enforced ceiling; any addition trims existing
  prose first and all three policy renderings stay measured by `budget.test.ts`.
- **Over-correction to a single change.** The guidance deliberately caps work in progress by
  available capacity rather than at one change, and keeps the chosen membership stable.
- **Review evidence.** Focus applies when selecting work, before review commitments. Once reviews
  are due, existing dispatch and coverage rules remain untouched.
