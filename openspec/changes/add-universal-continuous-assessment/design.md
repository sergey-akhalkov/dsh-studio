# Design

## Context

The live `continuousExecution` implementation in 7.0.0-rc14 is enabled but does not deliver the intended behavior. `parseOwnerText` in `packages/plugin-workflows/src/host/execution/scope.ts` accepts only explicit `/openspec-apply-change`, `/openspec-archive-change`, or `/openspec-archive` commands; ordinary owner prompts become an unpersisted `unresolved` result. The Host observes root pre-steps and records worker declarations, yet the target session had no execution record or assessments. Separately, `manager.ts` `runAssessmentCycle` writes placeholder assessment records and never invokes the bounded Flash assessment runner in `planning.ts`; all recorded executions had zero validated assessments.

The separate review-loop investigation in session `session-ac12e3a2-80e5-4018-b95d-879c8bca42b2` found a second failure class. The turn-close gate refuses completion without a current `PASS` or live review, the engine suggests a fresh round after `FINDINGS`, and explicit `workflows(start)` bypasses the unchanged-digest guard. Repeated reviews without edits spent tokens without moving the work. That enforcement fix belongs to the separate active change `require-repair-before-rereview`.

`require-repair-before-rereview` is being prepared in its own worktree. The older `add-continuous-parallel-execution` change remains active in `openspec/changes/` and is not synchronized into main specs; this change supersedes its periodic-assessment cadence, universal observation, and ordinary-prompt intake behavior where they conflict.

## Goals / Non-Goals

**Goals:**

- Make Session Execution Review a default, always-on Host behavior for every active root session and subagent, regardless of prompt form, goals, OpenSpec changes, or explicit execution registration.
- Trigger one mandatory review after each 30 minutes of accumulated active work, using one unified scheduler and real bounded semantic review.
- Combine deterministic process-health red flags with semantic review of scope, verified progress, remaining work, parallelization, bottlenecks, and process failures.
- Produce recorded corrective actions that are actually executed where authority allows, and verify their effect at the next review.
- Preserve active time, pending reviews, red flags, actions, and evidence across restarts; pause only for verified owner waits; stop immediately on user stop, completion, or withdrawn authority.
- Expose bounded read-only review status and outcomes in existing Workflows surfaces.

**Non-Goals:**

- Expanding owner authority through semantic interpretation or review findings.
- Replacing the immediate `require-repair-before-rereview` guardrail with a periodic check.
- Computing an optimal schedule or guaranteeing that every possible parallelization opportunity is discovered.
- Creating a separate orchestration application, external service, or per-session model loop outside the Workflows Host.
- Running periodic model calls for sessions with no active work or after stop/completion.

## Decisions

### D1. One periodic Session Execution Review, separate immediate enforcement

The Host owns one periodic review mechanism named Session Execution Review. It combines deterministic process-health checks with a bounded semantic review every 30 minutes of accumulated active work. There MUST NOT be a second periodic semantic-assessment timer for legacy `continuousExecution`.

The concrete review-loop enforcement remains in `require-repair-before-rereview`: preventing a `workflows start` on unchanged digest after `FINDINGS` and allowing a `needs_repair` turn close must happen synchronously before tokens are spent. Session Execution Review consumes the same review records, digests, and gate outcomes as evidence for its red flags and verifies whether the guardrail changed behavior. Combining the enforcement fix into this change would mix a deterministic gate contract with an observer/evaluator pipeline and would arrive too late to stop an active loop.

### D2. Observation is independent of authorization

Observation covers every active root and subagent session, including ordinary prompts, Goal sessions, change work, standalone tasks, and manually or automatically launched subagents. Intake parsing MUST NOT gate observation: an unresolved or partial scope is recorded as a review obligation, not as a reason to skip the review.

Authorization remains separate. Only authenticated owner events or structured owner actions authorize write scope or expansion. A review runs read-only and may examine the original owner request, session events, plans, tool results, Git and worktree state, runtime occupancy, and prior review records. Semantic findings are advisory until validated against evidence and existing authority; a missing or ambiguous obligation is reported as unresolved and requires owner clarification only for the decision that needs owner authority.

The observation record also captures the effective authenticated delegation restriction from the same owner event or session policy before any scope resolution, persists it across restarts, and carries it into assessment route selection. This restriction state is independent of `AuthorizationRecord` and is never inferred from model output or unauthenticated text.

### D3. Active-work accounting and 30-minute threshold

The Host maintains durable per-session/work-context active time. Time advances while the agent is doing model, tool, or reasoning work, while jobs or workers execute, and while the session waits for workers or resources. Time pauses only when the Host verifies that no independent active work remains and the only wait is an authenticated owner answer or decision. Stop, completion, withdrawn authority, or disabling the review layer disarms automatic review.

A session becomes due at each multiple of the configured active interval, defaulting to 30 minutes. Events such as turn close, checkpoint, new prompt, worker completion, or Host restart MUST NOT reset accumulated time or postpone an already-due review. The schedule is derived from accumulated active time, not from a quiet-gap timer that an event can push back. Persisted time and due markers are restored idempotently after restart.

Configuration is added as `sessionReview` on the Workflows row: `enabled` (boolean, default true) and `activeIntervalMinutes` (integer, default 30, bounded to a documented positive range). The existing `continuousExecution` settings remain for managed write admission and capacity; legacy `continuousExecution.assessmentIntervalSeconds` remains accepted for compatibility but no longer schedules a separate periodic model call. Shipped defaults enable both the existing managed execution settings and `sessionReview` with the 30-minute default.

### D4. Deterministic red flags before semantic review

Cheap deterministic checks run on Host events and the existing reconciliation loop without model calls. They cover at least:

- repeated review rounds on an unchanged input digest after `FINDINGS`, or repeated rounds without an intervening worktree change;
- repeated identical failed commands, builds, or tests with no relevant change between attempts;
- stalled, exited, or idle agents while their obligations remain unfinished;
- compatible free capacity while an independent ready lane waits;
- long waits for a resource, worker, or decision where progress is blocked;
- active time and model/token usage increasing while verified progress is absent;
- blocked gates with no available next action and cyclic workflow transitions without result change;
- recurrence of a problem after a remedy was claimed to fix it;
- pending unresolved decisions or stale obligations that block completion.

Every red flag records its kind, severity, subject, evidence references, first-seen time, suggested owner/action, and the root session tree that owns its evidence. Observed signals retain the session that produced them (including command attempts); deterministic checks group session-scoped observations by their owning session, never combine attempts across sessions, and scope flags to one verified root tree. A semantic review includes only flags whose root ownership and observed session match its captured tree, so independent roots sharing a repository cannot see each other's command evidence or flags. The root tree review and root session record carry the complete tree flag set, including when a subagent threshold triggers the review; a subagent's session record carries only flags observed for that subagent, and feedback to a specific executor stays within its assignment and inherited restrictions under D6. Checks are evidence-based and MUST NOT use fragile keyword lists as authority. Red flags are included in the next semantic review and are visible immediately; they do not reset or replace the 30-minute model review schedule and do not invoke extra model calls except through the unified due review.

### D5. Real bounded semantic review through the Flash route

The placeholder assessment cycle is replaced with a real bounded read-only review. At each due threshold the Host freezes a bounded review input containing the authenticated owner request(s), current scope and unresolved obligations, plan/tasks and worktree/commit evidence, session tree and active-time totals, deterministic red flags, capacity and reservations, previous findings/actions, and outcomes of prior remedies. Every input source is scoped to the reviewed root tree: resource-wait observations come only from executions owned by that tree, and shared capacity contributes only aggregate occupancy counts without foreign execution, lane, reservation, or release-condition identifiers. The Host persists every distinct authenticated owner request and clarification for a session as a separate requirement record with its full redacted content needed to verify that requirement, its digest, observation time, and source event reference; a later clarification MUST NOT overwrite an earlier open requirement. When a storage bound prevents complete retention of an open requirement, the record exposes the gap and the capture is refused with a visible overdue coverage cause instead of validating a truncated inventory. The route is selected through the existing `resolveAssessmentRoute` behavior using the authenticated restriction captured with the observation: reviewer children are launched through `reviewers.flash` with read-only, no-review-authority, no-delegation, bounded input/output/time/retries, and capacity accounting under the shared child limit. The launch boundary (`subagent-adapter.ts`) MUST enforce those restrictions and effective assessment bounds (including an effective output token limit no greater than `ASSESSMENT_BOUNDS.maxOutputTokens`) rather than relying on prompt text; if it cannot enforce them, the assessment is not started and a visible capability gap remains. When the owner forbids child delegation, the review runs as a bounded read-only assessment in the authorized lead context without launching a child and without review authority; ordinary Flash unavailability without such a prohibition remains visible pending/overdue with bounded retry.

The Host separates observation validation from managed-execution authorization. Observational coverage is validated against the captured authenticated owner request, observed obligations, input digest, and evidence without fabricating an `AuthorizationRecord` or `executionId`; missed owner work is recorded as observed obligations without granting write permissions. Managed actions still pass existing authorization validation, which rejects proposals outside accepted scope. A result that omits required obligations, contradicts evidence, or claims success without evidence is rejected and recorded as invalid, not as validated coverage. If the route is unavailable as above, the review remains visible as pending/overdue with cause and bounded retry; the Host does not silently substitute an unauthorized agent and does not block already authorized independent work.

Before sending or persisting review input, the Host minimizes and sanitizes it: only bounded context needed for the review is included, and credentials, secret values, and unrelated session content are stripped or redacted; stored snapshots and projections apply the same redaction. When multiple due sessions share a tree, one review coalesces their obligations and records coverage for each session. A review worker's own lifecycle releases capacity but MUST NOT recursively create another semantic review solely because that worker ended.

### D6. Hierarchical subagents and authority boundaries

Every subagent launch path is observed and attributed to its parent session tree. Each subagent accumulates its own active time, obligations, and red flags; the root review includes the entire descendant tree and cross-agent dependencies, and a due subagent review is coalesced into the full-tree review or uses the same full-tree obligation inventory.

A review triggered by a subagent threshold MUST still examine the complete owner request and every unfinished obligation of the whole root tree, using Host-supplied full-tree context rather than only the subagent's slice. The subagent's assignment and inherited restrictions constrain which actions and feedback it may receive or execute, not what the read-only review observes.

A subagent's findings stay within its assignment and inherited restrictions (including read-only and no-delegation restrictions). The full tree red-flag set belongs to the tree review rather than subagent-local feedback; any feedback to a specific subagent is limited to its assignment-local observations and inherited restrictions. A subagent cannot spawn assessors or additional workers to enact a remedy; when it needs another executor or broader scope, it reports a request to its lead or planner. Reviewer and assessor children are excluded from recursively generating reviews of their own internal work.

### D7. Corrective actions and effectiveness verification

A validated review produces structured, bounded actions or an explicit unresolved blocker. Actions map to existing authority and surfaces: dispatching or queueing an authorized independent lane, reducing an unnecessary dependency, requesting an owner decision, or flagging a process/agent failure for repair. The Host executes only actions already authorized by scope, policy, and capacity; unavailable actions are recorded with the blocking reason rather than silently dropped.

Validated findings that need the active agent's judgment are delivered through the existing Host steer path (`agent.steer` with role `user` and a `workflows-session-review` source, not an owner message) as one bounded visible inbox message at the next safe step, without interrupting the current tool. Already authorized mechanical actions execute directly without a steer. Findings with no action only update the review record and projection. Subagent findings roll up into the lead's consolidated message; subagent-local instructions stay within the assignment, and owner decisions go through clarification.

Each bottleneck carries a stable identity and first-seen time. The next review checks whether the previous action released it, and records released, persisted, or changed. Unresolved items retain their original age and obligations; unrelated events and new prompts MUST NOT reset them. A review that only emits prose without obligations, actions, or explicit unresolved reasons is incomplete.

### D8. Persistence, recovery, and stop precedence

Active-time accumulators, due markers, review captures, validated results, red flags, actions, remedy outcomes, and cancellation generations are persisted under the private repository execution coordination state with bounded retention. Host restart reconstructs pending and overdue reviews, reuses persisted active time, and avoids duplicate in-flight reviews across processes or restart.

User stop, session completion, withdrawn authority, or disabled `sessionReview` immediately prevents new reviews and actions. Late timer callbacks, reviewer completions, or recovery scans cannot rearm automation after stop. Pending records remain readable. Suspending only for a verified sole owner wait pauses active time and resumes accumulation on release.

### D9. Read-only visibility and cost accounting

Existing Workflows execution and timeline surfaces, including `packages/plugin-workflows/src/host/projection.ts` `sessionRuns`, expose bounded read-only Session Execution Review projections: review state, accumulated active time, next due time, covered and uncovered obligations, red flags with severity, findings, actions, remedy outcomes, and timer-versus-event model usage including retries and unknown token usage. Ordinary sessions without an execution id receive their own review history rows instead of relying on `executionRuns`; neighboring sessions remain isolated. Reads are side-effect free and redact secrets, private paths, and unrelated session content.

### D10. Migration and rollback

This change is additive to the Workflows Host but changes the periodic review contract of the pending continuous-execution work. When synchronizing specs, its Session Execution Review requirements supersede conflicting periodic-assessment, ordinary-prompt intake, and timer requirements from `add-continuous-parallel-execution`, while preserving managed execution authorization, capacity, review, checkpoint, and archive rules. `require-repair-before-rereview` remains a separate immediate guardrail.

Rollout enables `sessionReview` in shipped setup defaults with `activeIntervalMinutes: 30` and keeps the existing write-lane ceiling. Rollback disables `sessionReview.enabled` and preserves retained records, existing assignments, review evidence, and worktrees. No rollback deletes Harness homes or resets unrelated changes.

## Risks / Trade-offs

- **Periodic model cost** → deterministic checks are free, due sessions in one tree are coalesced, inputs/outputs/retries are bounded, and usage is measured; a continuously active hour costs two periodic reviews per active tree at the 30-minute default, with event-driven reviews, retries, and out-of-phase subagent thresholds accounted separately (the previous 900-second cadence cost four per hour).
- **Active-time edge cases across turns and restarts** → accumulate durable elapsed active segments with idempotent capture and controlled-clock tests covering restart, pause, and resume.
- **False-positive red flags** → require evidence references and severity; red flags inform the review and do not destructively mutate work without authority.
- **Review-loop harm happens before the 30-minute threshold** → keep `require-repair-before-rereview` as the immediate enforcement change and verify its effect through the health review.
- **Subagent observation gaps or privilege leakage** → use Host-owned session tree observations, keep subagent actions within inherited assignment restrictions, and strip secrets from projection.
- **Semantic hallucination or partial coverage** → validate structured output against the complete captured obligation inventory and reject missing coverage; owner decisions remain explicit.
- **Interaction with the pending continuous-execution change** → explicitly document supersession and reconcile deltas when archiving both changes; do not leave two periodic schedulers enabled.

## Risk posture

**Deployment model.** A portable DSH setup runs on an owner-controlled workstation with local Git repositories and sibling worktrees. The Workflows Host coordinates root and subagent sessions and may send bounded review context to the configured local Flash subagent route. Review records and active-time state live in the repository-local private execution directory and bounded projections in Workflows surfaces.

**Threat model.** Inputs include owner-authored prompts, model output, tool results, repository content, review records, runtime occupancy, and concurrent Host/session events. Prompt injection, a misleading reviewer response, stale or duplicate events, concurrent writes, restarts, and provider unavailability are untrusted inputs. The Host authenticates owner provenance, applies existing authorization and capacity rules, and treats semantic review output as advisory evidence validated against captured obligations.

**Disclosure boundaries.** Review input is limited to the bounded context needed for the review. Credentials, secret values, private keys, unrelated sessions, and unrelated workspace content (including red flags, command-attempt evidence, and resource-wait observations owned by another root session tree in the same repository) are stripped or redacted before the request reaches the reviewer and before snapshots, records, or projections are stored. Shared capacity contributes only aggregate occupancy counts to review input. Every open owner request and clarification remains represented as its own requirement so later clarification cannot erase unfinished scope. Reviewers are read-only and have no review, write, merge, archive, or delegation authority. Subagents receive only their assignment-local context and inherited restrictions; the full tree red-flag set stays in the tree review rather than subagent-local feedback.

**Data loss.** Data loss includes losing accumulated active time, due markers, pending or validated review records, red flags, actions, or remedy age across restart or concurrent update; dropping an outstanding obligation; replacing an open owner requirement with a later clarification or silently truncating its content instead of exposing a visible coverage gap; overwriting execution, review, or active-time state; discarding unfinished work or user edits; or deleting pending obligations on rollback.

**Security exposure.** Security exposure includes unauthorized writes or actions beyond accepted scope, granting permissions from semantic findings, leaking secrets, private paths, or another root session's flags or evidence to a reviewer or read-only projection, letting a review worker recurse or spawn assessors, violating an owner child-delegation prohibition, or executing a late review after user stop or withdrawn authority.

**P1 defect budget.** The target is zero unresolved P1 findings inside the changed review contracts before rollout. Reproducible failures inside this declared posture remain P0 under the existing rubric; unrelated hardening observations follow the existing owner decision path. This posture does not change review-round rules.

## Migration Plan

1. Add the `sessionReview` contract, validation, defaults, active-time persistence, and compatibility handling for the legacy assessment timer; keep existing `continuousExecution` settings valid.
2. Decouple observation from scope resolution in Host pre-step and subagent lifecycle hooks, then replace the placeholder assessment loop with the bounded Flash review pipeline and deterministic red-flag checks.
3. Wire corrective actions, outcome verification, recovery/stop handling, visibility, docs, and guidance; run controlled-clock, red-flag, restart, stop, and live ordinary-prompt/subagent acceptance before enabling shipped defaults.
4. Rollback by setting `sessionReview.enabled: false`; records remain readable and existing work returns to ordinary manual orchestration.

## Open Questions

None required before implementation. The exact wording of red-flag thresholds and the bounded `activeIntervalMinutes` range are configurable defaults to calibrate in the controlled acceptance tests without changing the required 30-minute default.
