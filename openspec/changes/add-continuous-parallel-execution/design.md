# Design

## Context

The [proposal](proposal.md) describes the delivery problem and intended outcomes.

The repository already establishes substantial parts of the desired execution policy.

- `workflows` owns review execution, checkpoint enforcement, work-progress checks, lane assignment and verification gates.
- `work-checkpoints` defines structured lane plans, ownership, worktree roots, authenticated decisions and executed bottleneck remedies.
- `goal-continuity` supervises root goals and preserves user-stop decisions without independently orchestrating arbitrary model turns.
- `session-coordinator` resolves coordination questions among eligible roots within one Host and workspace.
- `openspec/config.yaml` requires early commitment of shared contracts and permits independent work once its required inputs are available.
- The shipped setup enables parallel checkpoint enforcement and periodic checkpoint requests while keeping `reviewAutostart: false`.
- `plugin-backlog` contains dedicated implementation planning and worktree preparation patterns with its own approvals and execution limits.

The remaining responsibility is continuous operational scheduling.

Current lane and checkpoint gates evaluate declared work and observed assignments. A lead model can omit independent work during planning, delay dispatch while working on another task or leave capacity unused after a worker finishes. The existing controls cannot recover the elapsed delivery time after detecting those conditions.

The current checkpoint tool accepts at most eight inline lanes. Existing plan and checkpoint gates require assignment evidence for runnable non-lead lanes. An execution scheduler with bounded writing capacity therefore needs a shared representation of legitimate capacity waits and complete checkpoint coverage.

The DSH subagent adapter already supports activation with a parent, working directory, cancellation signal, structured output and delivery options. The Workflows Host observes subagent lifecycle events. Stage 0 must establish whether these facilities provide the complete lifecycle required for safe unattended execution.

## Goals / Non-Goals

### Goals

- Make continuous parallel execution the verified setup-wide default for eligible implementation work.
- Accept one implementation request without subsequent owner orchestration reminders.
- Account for all unfinished work within the authorized scope.
- Maintain useful execution concurrency across changes and within individual changes.
- Reduce delivery delays caused by unnecessary dependencies, unused capacity, delayed reviews and interrupted workers.
- Preserve existing independent review, authorization, checkpoint and integration requirements.
- Recover safely without duplicate writing ownership or lost obligations.
- Make the reasons for unused capacity observable.
- Evaluate improvements through delivery time, execution overhead and avoidable idle capacity.

### Non-Goals

- Computing a globally optimal schedule for unknown future work.
- Requiring workers for trivial or genuinely sequential tasks.
- Expanding the owner-authorized scope.
- Running unrestricted background execution after a user stop.
- Replacing the DSH runtime, goal supervisor, session coordinator or review engine.
- Creating an independent approval store or review protocol.
- Introducing a standalone orchestration application.
- Automatically publishing releases, changing live desktop profiles or granting additional permissions.
- Coordinating unrelated repository clones across machines.
- Making provider availability or model completion time deterministic.

## Decisions

### D1. Verify Host capabilities before promising unattended execution

Stage 0 uses a throwaway `DSH_HOME`, an isolated Git workspace and controlled worker assignments.

The capability probe establishes whether the supported DSH runtime can:

1. Activate an implementation worker through `SubagentRuntime.startActivation()` with a verified sibling worktree `cwd`.
2. Deliver accurate parent, child, start, completion and failure observations.
3. Start a successor after a worker completes while the lead is busy, waiting or between turns following a valid intermediate close, without an additional lead tool call or a root wake.
4. Bind Host-started assignments to existing lane reservations and both checkpoint evidence paths.
5. Associate activation attempts with durable execution and lane identities, including standalone assignments preceding the first checkpoint.
6. Reconcile confirmed and uncertain assignments after interruption.
7. Cancel owned activation attempts and prevent unauthorized continuation.
8. Obtain direct owner event provenance and independently register an accepted implementation scope before substantive managed writes through supported entry points.
9. Preserve execution behavior across supported parent, turn, waiting and plugin lifecycle transitions.
10. Coordinate competing reservations across linked worktrees and participating sessions.
11. Transfer exclusive access to a completed worker checkout to the lead and submit a review against that checkout's verified code and checked task section.

The probe must distinguish observed runtime guarantees from proposed adapter behavior.

An unsupported capability prevents activation of the dependent guarantee. Independent verified mechanisms can proceed without advertising unsupported autonomy.

The probe must identify entry points that cannot establish authorization before writes or cannot preserve the required execution context after an intermediate close. Those paths remain outside unattended execution until supported.

**Rationale.** The current adapter demonstrates that Host activation exists. Its presence does not establish every required parent lifecycle, recovery, authorization or cancellation guarantee.

**Alternatives considered.** Assuming background activation support from the existing review executor would leave the most important execution guarantee unverified. A model-driven retry loop would preserve the original dependence on lead attention.

### D2. Place the scheduler inside the Workflows Host

The scheduler belongs under `packages/plugin-workflows/src/host/execution/`.

It integrates with existing Host services through `index.ts`, `tools.ts`, `subagent-adapter.ts`, `lane-roots.ts`, `lanes.ts`, review admission and the existing observation pipeline.

Responsibility remains divided as follows.

| Component | Responsibility |
| --- | --- |
| Lead agent | Interpret intent, resolve semantic dependencies, make architectural decisions and own task ticks |
| Execution scheduler | Maintain work inventory, resource reservations, dispatch, recovery and scheduling decisions |
| Unit owner | Deliver the accepted outcome and retain responsibility for outstanding obligations |
| Worker | Execute one assigned lane within its permitted scope and deliver verified work to the lead |
| Workflows review engine | Determine review eligibility, execute reviews and verify evidence |
| Goal continuity | Supervise authorized goals and preserve continuity restrictions |
| Session coordinator | Resolve eligible cross-root coordination questions within its existing authority |
| User | Determine scope, completion boundary and decisions requiring owner authority |

The scheduler is an execution responsibility of `workflows`. It does not become an alternative gate owner.

The goal supervisor and checkpoint mechanism remain non-waking within their existing boundaries. The session coordinator remains responsible for coordination questions and its existing advisory decisions.

**Rationale.** `workflows` already observes the relevant lifecycle events and owns the gates that determine whether execution can complete.

**Alternatives considered.** A separate orchestration plugin would require synchronization of assignments, review ownership and completion state across additional authorities. Extending goal continuity would conflict with its established supervision boundary. Repurposing the session coordinator would expand its workspace and Host authority.

### D3. Register an immutable authorized scope revision

An execution represents one accepted scope, its completion boundary and its owning execution context.

Structured implementation entry points register the scope automatically. Free-form implementation requests use the ordinary agent registration step before substantive managed implementation begins.

#### Independent authorization source

Before accepting the first `execution_begin`, the Host constructs an authorization record independently of the model's proposed arguments.

The permitted sources are:

- A direct owner message observed through the authenticated root-session event stream.
- A structured implementation action selected by the user through an existing trusted interface.
- An authenticated answer to a Host-issued clarification identifying the proposed scope and completion boundary.

The existing optional intent classifier recognizes `new-change`. Its classification, confidence and reason cannot establish an execution authorization. Planner output, model-generated tool arguments, repository contents and workflow summaries cannot independently grant authority.

For ordinary requests the Host recognizes unambiguous implementation instructions with explicit target identifiers, an explicit active-change selector or an explicit standalone task and permitted paths.

For a named OpenSpec change the Host resolves its accepted plan, verified owned paths and applicable completion obligations. The owner-selected change and its accepted artifacts define the available implementation boundary. Explicit user restrictions further narrow that boundary.

An explicit request to implement a change establishes the `implement` boundary unless the owner also authorizes a broader outcome.

For an authorized standalone task, the Host captures the requested task description and canonical repository-relative write paths.

When a direct request cannot establish the affected changes, permissible write paths or completion boundary, the Host requests clarification of that specific ambiguity through the existing authenticated user-question path.

Independent work already covered by valid authorization continues.

Routine decomposition, worker selection and worktree allocation require no additional user confirmation.

#### Authorization record

The Host-authenticated record contains:

| Field | Meaning |
| --- | --- |
| `authorizationId` | Stable identity of the accepted authorization |
| `sourceKind` | Direct owner event, structured owner action or authenticated clarification |
| `sourceEventId` | Host-observed initiating event identity |
| `rootSessionId` | Authorized root session |
| `originTurn` | Turn associated with the accepted request |
| `repositoryId` | Canonical repository identity |
| `workspaceId` | Owning workspace identity |
| `scopeRevision` | Monotonic revision of the accepted scope |
| `scopeKind` | Selected changes, active-change snapshot or standalone task |
| `units` | Resolved authorized unit identities |
| `allowedPaths` | Canonical maximum write scope for each unit |
| `planDigest` | Accepted implementation plan and ownership identity where applicable |
| `completion` | Authorized completion boundary |
| `parallel` | Effective delegation restriction |
| `generation` | Current authorization and cancellation generation |

The record uses existing Host authentication principles. Its trusted representation remains outside tracked files.

The plan digest binds task identities, ownership and relevant scope-defining artifacts. Ordinary checkbox progress and publication of applicable approval evidence do not expand accepted scope.

The Host revalidates the record before admission, scope revision, recovery and consequential operations. A changed scope-defining plan requires reconciliation against the accepted boundary.

The Host validates model proposals against the authenticated record even on the first `execution_begin`.

A requested path must be contained within the authorized path set using repository-aware canonicalization. A requested change must belong to the accepted inventory. Requested completion and parallelism cannot exceed the recorded permissions.

An unauthorized expansion returns `SCOPE_NOT_AUTHORIZED` before creating an execution, worktree, reservation or child.

An unresolved owner decision returns `OWNER_DECISION_REQUIRED`. An obsolete scope revision returns `SCOPE_REVISION_STALE`.

The proposed `workflows` actions are:

| Action | Required inputs | Result |
| --- | --- | --- |
| `execution_begin` | `scope`, `completion` | Execution identity, scope revision, resolved inventory and effective policy |
| `execution_status` | `executionId` | Read-only execution status |
| `execution_stop` | `executionId` | Durable cancellation state and preserved work information |

`execution_begin` accepts an optional `parallel` restriction. The Host derives effective permissions from the accepted request and existing authorization mechanisms.

Supported scope forms are:

- `{"kind":"changes","changes":["add-example"]}`
- `{"kind":"active_changes"}`
- `{"kind":"task","description":"Authorized standalone task","paths":["packages/plugin-example/"]}`

The active-change selector captures an `openspec list --json` inventory snapshot when the user requests that scope.

Completion boundaries are `implement`, `archive` and `integrate`. Each boundary includes its applicable existing verification obligations. A requested boundary cannot independently authorize an operation requiring additional owner approval.

A subsequent authorized scope change creates a new revision. Planning results and assignments are checked against the current revision before admission.

Execution actions return the successful structured fields defined in the interface contract. Failures contain `ok: false` and an `error` object with `code`, `message`, `executionId`, `laneId`, `retryable`, `requiresOwner` and `details`.

The existing bounded tool transport remains applicable.

**Rationale.** Independent Host authorization makes the first registration verifiable and prevents the model from authorizing its own proposed expansion.

**Alternatives considered.** Inferring authorization solely from repository contents would risk executing unrelated changes. Treating the first model call as authoritative would make initial scope expansion undetectable. Requiring a dedicated user orchestration command would preserve the original usability problem.

### D4. Separate units, lanes and assignment attempts

An execution contains accountable work units. Each unit contains one or more execution lanes.

An assignment represents one physical attempt to execute a lane.

| Entity | Stable responsibility |
| --- | --- |
| Execution | Accepted scope, authorization and completion boundary |
| Unit | One accountable outcome, usually an OpenSpec change |
| Lane | Independently assignable work with explicit prerequisites and ownership |
| Assignment | One worker activation attempt |
| Bottleneck | A persistent obstacle and its attempted remedies |

A unit retains its accountable owner across worker replacement. The unit can include several independently owned writing lanes.

A lane records its identity, unit, kind, current state, owner, task coverage, permitted write paths, dependencies, assignment, worktree identity and base revision.

Execution states are `planning`, `running`, `blocked`, `recovering`, `stopping`, `stopped`, `completed` and `failed`.

Lane states are `planned`, `ready`, `capacity_wait`, `reserved`, `preparing`, `starting`, `running`, `blocked`, `awaiting_review`, `needs_correction`, `awaiting_integration`, `recovering`, `completed`, `failed` and `cancelled`.

A `capacity_wait` lane has satisfied its work dependencies and awaits available compatible capacity. It remains unfinished and retains queue membership.

A planning execution may dispatch independently validated lanes. An awaiting-review lane can release its writing capacity while retaining logical responsibility for corrections and preserving its worktree.

**Rationale.** The lifetime of a work obligation frequently exceeds the lifetime of a model context or subagent process.

**Alternatives considered.** Treating a worker as the durable unit of work would make worker termination indistinguishable from completion or abandonment.

### D5. Coordinate reservations through private repository-local state

Resolve the Git common directory with `git rev-parse --path-format=absolute --git-common-dir`.

The proposed shared coordination paths are:

```text
<git-common-dir>/dsh-studio/execution/state.json
<git-common-dir>/dsh-studio/execution/state.lock
```

The registry contains execution metadata, outstanding obligations, resource reservations, assignment attempts, authorization references, capacity waits, cancellation generations and recovery state.

Conflicting updates are serialized across processes. State transitions use atomic persistence and verified ownership.

The registry carries a monotonic state generation. Admission decisions and gate snapshots bind that generation and the applicable execution revision.

The shared registry provides coordination facts. Authorization, checkpoint evidence, review approval and confirmed worker identity require validation against their respective Host authorities.

A participating Host must authenticate the evidence it consumes and reconcile relevant Git and runtime observations. An unsigned, inconsistent, stale or unreadable record cannot establish permission to write, resume, suppress a gate or take over another assignment.

Existing `.dsh/lane-roots.json` reservations remain authoritative for the applicable lane-root guards. The scheduler coordinates repository-wide capacity and scope reservations with those guards.

A writing assignment requires successful completion of both applicable reservation checks. Failure or ambiguity prevents dispatch.

The registry stores only required execution information. Private transcripts, credentials and unrelated workspace contents are excluded.

The authoritative sources remain distinct.

| Information | Authority |
| --- | --- |
| Requested work | Host-authenticated owner authorization and accepted OpenSpec scope |
| Repository state | Git and filesystem observations |
| Execution assignment | Scheduler registry and confirmed runtime observations |
| Review approval | Existing authenticated Workflows evidence |
| Continuity and user stop | Existing applicable owner and continuity signals |

**Rationale.** Linked worktrees share Git repository identity while maintaining separate working directories. A common coordination location permits atomic repository-level reservation decisions.

**Alternatives considered.** A process-local queue cannot coordinate separate Hosts. A registry inside each working tree would permit conflicting reservations across linked checkouts. A shared external service would introduce an unnecessary deployment dependency.

### D6. Plan incrementally at two levels

The scheduler inventories authorized units and starts bounded read-only planning assignments for units without a usable current plan.

Each planner supplies:

- Unit and scope revision.
- Base Git revision.
- Remaining task identities.
- Proposed execution lanes and write scopes.
- Required contracts and implementation dependencies.
- Test and verification obligations.
- Review, synchronization and integration obligations.
- Unassigned work with an explicit reason.
- Material risks.

The scheduler validates task coverage, path containment, ownership compatibility, prerequisite references and authorization.

Validated work becomes eligible immediately. A slow planning assignment cannot create a global planning barrier.

Within a substantial unit, planning identifies independently assignable work while preserving one accountable owner.

Every unfinished task remains represented in the execution state. An incomplete decomposition cannot establish completion.

**Rationale.** Initial parallel planning exposes cross-change dependencies and independent implementation opportunities before the lead becomes absorbed in one unit.

**Alternatives considered.** A single sequential planning pass increases startup latency. Waiting for all planners before dispatch unnecessarily serializes already understood work.

### D7. Use event-driven, work-conserving scheduling

The scheduler responds to scope changes, planning results, worker lifecycle events, resource changes, committed contracts, dependency releases, review outcomes, integration results and authorized owner decisions.

A periodic reconciliation pass detects missed events.

Each pass:

1. Verifies current authorization and cancellation generation.
2. Reconciles runtime, Git, reservations and review evidence.
3. Updates unfinished obligations and dependencies.
4. Identifies compatible ready work.
5. Calculates available capacity.
6. Selects a compatible set of assignments.
7. Reserves the selected work atomically.
8. Initiates the assignments without waiting for unrelated results.
9. Records verified capacity waits for remaining eligible work.
10. Evaluates remaining idle capacity and bottlenecks.
11. Persists and publishes observed progress.

Overlapping passes are serialized or coalesced without losing pending work.

The scheduler considers resource compatibility, downstream work unlocked, critical-path impact, waiting time, preparation cost and fairness between active executions.

For a small candidate set, it prefers a useful compatible combination over an unnecessarily restrictive individual assignment when that improves delivery.

The initial writing limit is eight concurrent lanes across participating sessions sharing the repository. Active and reserved writing slots count against the same limit. The effective limit respects provider capacity and stricter applicable restrictions.

Read-only planning and bottleneck analysis use bounded available resources. Existing review admission remains exempt from the scheduler's writing limit and retains the review engine's admission semantics.

#### Verified capacity waits

A lane enters `capacity_wait` when all its actual work prerequisites are satisfied and the current admission pass establishes that compatible capacity is exhausted.

The Host records:

- Execution identity and scope revision.
- Owning root session and workspace.
- Lane identity, fingerprint and mode.
- Required resource class.
- Effective capacity limit.
- References to the current occupying assignments or reservations.
- Registry generation and queue membership.

The Host verifies that the referenced reservations remain applicable and collectively consume the relevant capacity.

`capacity_wait` is a scheduler-owned admission state. It supplies no live-worker evidence, completion evidence, bottleneck remedy or serial resource decision.

A model cannot create the state by declaring a lane blocked or writing a reason into a checkpoint.

The scheduler issues a consistent gate snapshot containing confirmed live assignments and verified capacity waits. Both plan-level and checkpoint-level gates consume that snapshot under D12.

A capacity release invalidates affected waits and immediately triggers another admission pass.

For example, when groups 2 through 9 occupy eight writing slots and group 10 is ready, group 10 remains in the queue. An intermediate turn may close with the other obligations satisfied. Completion of a worker releases a slot and causes group 10 to start without another lead tool call.

When a waiting lane has an available compatible slot, its previous wait no longer excuses missing assignment evidence.

A failed preparation, expired reservation or lost worker observation requires reconciliation. An uncertain activation remains subject to D13.

**Rationale.** Event-driven refill removes avoidable waiting between waves and reconciles bounded execution capacity with the existing requirement to account for every independent lane.

**Alternatives considered.** Fixed waves leave resources idle behind slow workers. Strict FIFO can select a restrictive assignment that prevents several compatible lanes from starting. Unlimited concurrency can increase contention, cost and integration delays. Fabricating dependency edges or serial notes would conceal runnable work and weaken existing gate evidence.

### D8. Preserve existing lane identity and worktree rules

Writing workers use sibling worktrees.

Proposed naming is:

```text
<repository-parent>/wt-<executionId>-<laneId>
lane/<executionId>/<laneId>
```

The Host validates generated identifiers, destination containment, branch identity, base revision and existing worktree contents.

A new assignment follows this sequence.

1. Reserve the lane, writing capacity and compatible write scope.
2. Prepare the sibling worktree at the authorized revision.
3. Obtain the applicable existing lane-root reservation.
4. Capture the exact lane tag, fingerprint and assignment identity.
5. Persist activation intent and any required standalone binding.
6. Submit the activation through the existing adapter.
7. Confirm the child through runtime observations.
8. Settle the live assignment using the existing ownership checks.

Plan-bound workers retain exactly one `lane-tag: <change>#<n>` in the recognized start identity. Ad-hoc checkpoint lanes retain exactly one `checkpoint-lane: <checkpointId>/<laneId>`.

The adapter must preserve the identity needed by the existing Host evidence path. A prompt-only tag, pending activation or unconfirmed child supplies no assignment evidence.

#### Standalone assignments before the first checkpoint

A managed standalone task may contain independent lanes before the lead has called `work_checkpoint`.

The existing `checkpointIdFor(sessionId, turn)` function provides a deterministic checkpoint identity for a root turn.

Before dispatch, the Host obtains the checkpoint identifier for the authorized originating turn and records an authenticated standalone start binding.

The binding contains:

| Field | Meaning |
| --- | --- |
| `executionId` | Active managed execution |
| `scopeRevision` | Authorized execution revision |
| `rootSessionId` | Owning root session |
| `originTurn` | Turn establishing the standalone assignment |
| `checkpointId` | Existing deterministic identifier for that session and turn |
| `laneId` | Stable standalone lane identity |
| `owner` | Declared non-lead owner |
| `scope` | Canonical permitted lane paths |
| `mode` | Existing lane mode |
| `fingerprint` | Existing ad-hoc lane fingerprint |
| `assignmentId` | Durable activation attempt |
| `root` | Verified assigned worktree root |
| `generation` | Applicable authorization and cancellation generation |

The activation carries the existing single `checkpoint-lane: <checkpointId>/<laneId>` tag.

The Workflows `goalCheckpointLane` and `laneStartTarget` path and the goal-continuity `laneStartOf` path consult the same authenticated binding when the ordinary checkpoint record does not yet exist.

The binding is accepted only for its matching scheduler-owned activation attempt, current authorization, parent, lane fingerprint and reserved root. A predictable checkpoint identifier or copied tag provides no authority.

The Host confirms the assignment using the actual child identity and successful activation evidence.

The binding does not create a checkpoint file, establish a checkpoint digest or represent a successful model checkpoint call.

The first genuine checkpoint covering the assignment must include its live lane through the inline or authenticated overflow representation in D12.

When the checkpoint belongs to a later turn, the live assignment is matched by execution revision, owner session, child handle, stable lane identity and unchanged fingerprint. The checkpoint retains its own ordinary turn identifier.

The Host rejects a changed owner, scope, mode, root, stale attempt or exited child as evidence for the original assignment.

A valid existing checkpoint record remains authoritative for ordinary checkpoint-tagged starts. The pre-checkpoint binding cannot override a contradictory authenticated record.

Path overlaps are resolved through decomposition, ownership consolidation or dependency ordering. Shared resources retain the existing `resource:` semantics.

The lead may own at most one runnable writing lane.

**Rationale.** The existing deterministic checkpoint identifier allows early standalone dispatch while preserving the established tag grammar and authenticated checkpoint lifecycle.

**Alternatives considered.** Waiting for the first checkpoint would introduce an avoidable scheduling barrier. Creating a synthetic checkpoint would weaken authenticated evidence. Trusting a predictable tag without a matching Host binding would permit false assignments.

### D9. Release dependencies at the earliest verified revision

The dependency graph distinguishes `contract_committed`, `implementation_ready`, `review_passed`, `integrated`, `resource_released` and `owner_decision_received`.

A shared interface can become a short contract-preparation lane.

The agreed contract and required change artifacts are committed before dispatching consumers that depend on them.

Consumers become eligible when the necessary revision is available in their checkout. Work requiring completed behavior remains blocked until its implementation prerequisite is satisfied.

Common mutable artifacts and generated setup outputs receive explicit ownership or a serialized integration operation.

The lead is the sole owner of task checkbox changes for managed OpenSpec execution. Workers retain the existing prohibition against ticking `tasks.md`.

The lead can exercise that ownership in an exclusively handed-off sibling checkout containing the verified implementation. The review handoff protocol in D10 determines when this access is safe.

**Rationale.** Treating the complete producer implementation as a prerequisite for every consumer unnecessarily extends the critical path. A single tick owner preserves consistency across independently prepared worktrees.

**Alternatives considered.** Speculative work against uncommitted interfaces risks incompatible implementations. Serializing entire changes because they share one artifact wastes independent execution opportunities. Allowing workers to tick shared task documents would conflict with the existing assignment contract.

### D10. Submit managed review requests through existing authority

The shipped `reviewAutostart: false` setting remains effective for passive change-event and turn-close triggers.

Managed execution submits concrete, scoped review start requests through the owning Workflows start path when accepted execution work becomes eligible.

These requests use the existing definition and unit selectors in the applicable owning context. The scheduler issues all eligible requests before awaiting their results.

The scheduler does not submit an unrestricted workspace-wide `all: true` call for a smaller execution scope.

Existing explicit batch starts remain available outside managed scheduling.

#### Worker-to-lead review handoff

The implementation worker completes its assigned behavior and narrow verification, commits its authorized implementation changes and reports:

- Assignment and lane identity.
- Worktree identity and branch.
- Base and implementation revisions.
- Completed task identities.
- Changed paths.
- Verification commands and observed results.
- Remaining obligations and known risks.

The worker does not tick `tasks.md` or publish review approvals.

The scheduler verifies the report against Git, the current plan and observed execution evidence.

The handoff then follows this sequence.

1. Confirm that the writing worker has exited or relinquished write access through a verified runtime transition.
2. Preserve the sibling worktree and transfer its exclusive write reservation to the authorized lead operation.
3. Verify the worktree root, branch, implementation revision, task identities, plan fingerprint and applicable checked-task baseline.
4. Confirm that the implementation and required narrow checks justify the requested task tick.
5. Have the lead apply the specific checkbox change in `openspec/changes/<change>/tasks.md` inside that same sibling worktree.
6. Record the lead-owned tick and resulting revision through the existing attributable write and Git mechanisms.
7. Re-read the sibling's task document and resolve the checked review unit using the existing task or section resolver.
8. Verify that every checked task in the resolved review unit has its required implementation inputs in that checkout.
9. Submit the scoped review through a verified Workflows execution context bound to the handed-off sibling.
10. Capture the reviewed input identity and allow independent review and ordinary approval publication.
11. Preserve the implementation, tick and published portable evidence for controlled integration.

The lead serializes task-document writes for a change. Independent reviews can run concurrently once their respective handoffs are complete.

The transfer remains subject to the one-lead-lane limit, the existing worktree guards and applicable resource restrictions.

The Host must verify the review workspace through its actual execution context. A path supplied only in model arguments cannot establish the review input root.

If the runtime cannot establish an authorized Workflows context for the handed-off checkout, the affected handoff remains blocked until the capability is supported.

A checkbox present only in the lead's original checkout does not make the worker sibling eligible.

A missing checked task, changed implementation revision, incompatible plan, unrelated dirty content or unresolved writing ownership prevents review submission for that handoff.

When another sibling already contains accepted changes to the task plan, the lead reconciles the relevant task identities and checked coverage before the next tick. An implementation-dependent checkbox cannot be propagated into a checkout lacking its corresponding code.

Two workers completing independent sections of one change therefore produce two independently reviewable sibling checkouts. Each contains the verified code and its applicable lead-owned tick before review admission.

The integration operation combines their compatible implementation changes, checkbox changes and authentic portable approval records. It revalidates task identity, reviewed coverage and current evidence against the combined result.

Conflicting task-document changes require explicit reconciliation. Integration cannot overwrite another lane's tick or treat a stale approval as current.

A completed handoff remains represented as `awaiting_review` or `awaiting_integration`. The scheduler retains its outstanding obligations and prevents another implementation dispatch for the same delivered work.

#### Review authority

The managed request path preserves:

- Definition start permissions.
- Direct owner confirmation where required.
- Current review unit identity.
- Existing live coverage and deduplication.
- Reviewed-input digests and checked-task coverage.
- Review retry and settlement rules.
- Independent reviewer requirements.
- Existing verdict and approval publication.

An execution request does not manufacture user confirmation or override matching settled findings. Findings return to the accountable owner. Corrected work is reconsidered through ordinary eligibility rules.

A correction requiring further writes receives a new verified assignment against the retained or reconciled worktree before another handoff.

**Rationale.** Scoped execution-owned requests remove routine manual scheduling while retaining the existing passive-autostart policy. Lead-owned ticks in the reviewed checkout reconcile worker restrictions with the existing checked-section review contract.

**Alternatives considered.** Enabling global `reviewAutostart` would change unrelated review behavior. Introducing a separate reviewer queue would duplicate existing admission and evidence machinery. Ticking only the lead checkout would leave worker sections unresolved. Allowing a reviewer to infer completion from a worker report would weaken the existing evidence model.

### D11. Detect bottlenecks continuously and verify remedies

Each material bottleneck records:

- Stable cause identity.
- Affected lanes.
- First observation.
- Last confirmed progress.
- Responsible owner.
- Attempted remedies.
- Expected release condition.
- Observed outcome.

Detection uses execution events and elapsed time alongside existing checkpoint information.

The scheduler first considers available deterministic remedies. These include dispatching ready work, reconciling satisfied prerequisites, releasing obsolete reservations, prioritizing shared dependencies and submitting overdue eligible reviews.

When semantic analysis is required, the scheduler requests bounded read-only investigation of the affected work.

A substantial remaining lane with unexplained unused capacity triggers additional decomposition analysis.

Equivalent investigations are suppressed while the relevant state remains unchanged.

A remedy remains open until its expected release condition is observed. An unsuccessful attempt preserves the cause's age and requires another route.

The scheduler distinguishes productive long operations from stalled work using available progress evidence.

**Rationale.** Initiating a remedy proves that an action started. Observing the release condition establishes whether it actually improved execution.

**Alternatives considered.** A permanently running supervisor model would repeatedly consume resources while execution state remains unchanged. Checkpoint-only analysis would retain model-dependent reaction delays.

### D12. Preserve checkpoint and continuity boundaries

Managed execution supplies bounded, confirmed assignment and bottleneck observations to the existing checkpoint request mechanism.

The model remains responsible for the authenticated `work_checkpoint` call, verified facts, semantic assessment and applicable decisions.

An earlier confirmed worker start can satisfy existing assignment evidence while it remains live and matches the applicable fingerprint. It cannot satisfy a later `worker_start` remedy requiring a subsequent start with the correct checkpoint and bottleneck identifiers.

A queued reservation never becomes worker evidence.

#### Shared gate snapshot

The scheduler provides a Host-authenticated snapshot for the current root session and execution revision.

The snapshot binds:

- Execution and authorization identities.
- Root session, workspace and repository.
- Current scope and cancellation generations.
- Registry generation.
- Effective writing capacity.
- Confirmed assignments and fingerprints.
- Verified `capacity_wait` entries and their occupying resource references.
- Current handoff and review obligations.

The Workflows plan gate, including `evaluateLaneParity`, and the checkpoint gate, including `checkpointLaneIssue`, evaluate the same current snapshot.

The plan gate applies the existing structural, ownership and overlap checks before excluding a verified capacity-wait lane from its missing-assignment calculation.

The checkpoint gate requires coverage of every confirmed live worker. A verified waiting lane is outside the currently dispatchable set until compatible capacity becomes available.

The existing goal-continuity checkpoint implementation consumes the same verified coverage semantics when performing its applicable checks.

A capacity wait cannot suppress another lane's missing assignment, an overlapping write scope, a second lead-owned runnable lane or an invalid worktree.

An unavailable, inconsistent or stale snapshot cannot grant an exemption. The Host reconciles the affected state and applies the ordinary gate behavior for any remaining dispatchable unassigned lane.

The close path rechecks the relevant state generation before accepting the result. A concurrent capacity release or assignment change causes reconciliation and a fresh evaluation.

#### Bounded checkpoint representation

The existing limit of eight inline `work_checkpoint.lanes` entries remains unchanged.

The checkpoint includes confirmed live assignments before any queued work. Queued work is represented through a separate Host-produced coverage reference outside the model-supplied lane array.

The reference contains:

| Field | Meaning |
| --- | --- |
| `executionId` | Managed execution identity |
| `scopeRevision` | Current authorized scope revision |
| `snapshotGeneration` | Verified execution snapshot generation |
| `queuedCount` | Number of capacity-wait lanes |
| `queuedDigest` | Digest of the ordered verified queue identities and fingerprints |
| `liveOverflowCount` | Number of confirmed live lanes exceeding the inline bound |
| `liveOverflowDigest` | Digest of their ordered assignment identities and fingerprints |

The Host binds the reference to the authenticated checkpoint record and its existing write-time digest.

The exact queue and overflow membership remains available in the private execution snapshot. The model cannot supply or override the reference.

When the confirmed live set fits within eight entries, every live worker must appear inline. A queued lane cannot displace a live lane.

When the live set exceeds eight entries, the Host determines the required inline and overflow sets consistently from the current assignments. Required lead and checkpoint-referenced lanes receive inline priority within the existing input constraints. The remaining live identities use a stable lane-identity order.

The Host resolves the authenticated overflow reference and expands the logical verification set before checking live-worker coverage, fingerprints, ownership and overlaps.

A missing or relabelled required worker cannot be hidden by choosing different inline entries or claiming overflow.

The checkpoint derives remaining work from unfinished inline lanes and verified managed queue and overflow membership. Its bounded summary includes pending counts without embedding an unbounded queue.

A model-supplied ninth inline lane remains invalid.

An outstanding queue prevents a `done` checkpoint from establishing completion.

#### Saturated execution example

An implementation plan has eight live writing assignments for groups 2 through 9 and one additional independent ready lane for group 10.

The scheduler verifies eight occupied writing slots and records group 10 as `capacity_wait`.

The model records the eight live lanes in its checkpoint. The Host attaches the verified queue reference for group 10.

With all other checkpoint, work-progress, remedy and review obligations satisfied, both lane gates allow an intermediate close without consuming a refusal or requiring a ninth worker.

When a writer finishes, the scheduler invalidates the capacity wait, reserves group 10 and initiates its worker without a new lead call.

Subsequent checkpoints cover the updated live set and remaining obligations.

This capacity exception applies only to dispatch eligibility. It cannot establish a completed objective or satisfy an independent bottleneck remedy.

The goal supervisor retains its existing non-waking behavior. Managed scheduling is performed by the Workflows Host within a verified live execution context.

**Rationale.** A shared authenticated snapshot makes bounded execution capacity compatible with complete lane accounting. A separate bounded coverage reference preserves every live assignment and the existing checkpoint input limit.

**Alternatives considered.** Increasing the checkpoint limit would merely move the conflict to a larger workload. Omitting live worker lanes would weaken ownership checks. Treating waiting lanes as assigned or manufacturing `blockedBy` relationships would create false evidence. Allowing scheduler state to satisfy checkpoints directly would weaken existing authentication requirements.

### D13. Make recovery conservative and stop authoritative

Assignment attempts persist before external activation.

Recovery reconciles existing child observations, current Git state, worktree ownership, review evidence, parent identity and execution authorization.

An exited worker's successor receives the verified revision, remaining tasks, evidence, outstanding reviews and next action.

An uncertain activation remains reserved until runtime evidence establishes whether reassignment is safe. A timeout alone cannot establish worker termination.

Recovery attempts are bounded. Exhausted recovery leaves an observable unresolved obligation.

The Host reconstructs capacity waits, standalone bindings and review handoffs only from verified current execution state.

A missing or corrupt registry during recovery cannot establish that the repository is free of active writers. The scheduler withholds conflicting operations until it reconciles existing reservations, worktrees, runtime observations and authorization.

An accepted stop:

1. Persists a new cancellation generation.
2. Disables further admissions for the execution.
3. Requests cancellation of owned active operations.
4. Preserves worktrees and uncommitted work.
5. Prevents late events from scheduling additional actions.

Every dispatch, retry, review submission, task handoff and integration rechecks cancellation before starting.

A stopped execution cannot automatically resume after restart. Continuing its remaining work requires renewed authorization.

**Rationale.** Duplicate writers and unintended continuation are more damaging than temporarily withheld uncertain work.

**Alternatives considered.** Blind retry after an activation timeout can start two workers against the same worktree. Automatic cleanup on interruption can destroy recoverable work.

### D14. Serialize shared integration and preserve verification

Integration into the same authorized target is serialized.

Independent implementation continues during integration when repository and runtime conditions permit.

Lane-level verification remains narrow. Required generated outputs are produced through existing generation and build commands.

The integration owner reconciles each handed-off implementation revision, its lead-owned task changes and its applicable portable approval records.

Combining sibling worktrees must preserve independently completed tasks and detect conflicting plan changes. The integration owner re-evaluates current review coverage after combining the work.

A build that could interrupt a live review waits until safe execution is possible. Independent writes can proceed when the reviewer uses an appropriate frozen snapshot. Live-input fallback retains the existing write restrictions.

The final integration batch receives one full gate on its pinned revision. A later code or artifact revision invalidates that gate's applicability.

The scheduler verifies all applicable synchronization, review, archive and integration obligations before marking the execution complete.

**Rationale.** Parallel preparation and sequential mutation of shared integration targets reduce contention and preserve evidence applicability.

**Alternatives considered.** Concurrent mutation of one integration target increases merge races. Running the full repository gate independently for every worker multiplies cost and can interrupt reviews.

### D15. Reuse existing observability surfaces

Existing Workflows and timeline views expose bounded execution progress.

The projection contains:

- Scope coverage and completion state.
- Running, ready, capacity-waiting and blocked lanes.
- Owners and worktree identities.
- Active, reserved and available capacity.
- Review handoffs and integration activity.
- Limiting dependencies and attempted remedies.
- Pending owner decisions.

The requesting workspace sees its own execution records. Other participating workspaces contribute aggregate resource pressure without exposing their private execution details.

Status reads cannot initiate scheduling, recovery or review execution.

The scheduler measures scheduling latency, worktree preparation, provider startup, review admission, integration waiting, retries, model consumption and elapsed delivery time separately.

Avoidable idle capacity is the accumulated number of compatible unused slots multiplied by the time during which additional authorized ready work could have been admitted.

A genuine dependency wait contributes no avoidable slot-seconds.

A verified capacity wait contributes no avoidable slot-seconds while compatible capacity remains exhausted. Once that capacity becomes available, any avoidable admission delay contributes to the measurement.

**Rationale.** Existing surfaces already provide the operational context. Additional execution data makes scheduling behavior explainable without introducing a separate monitoring application.

**Alternatives considered.** A standalone dashboard would require another product surface and additional monitoring responsibilities for the owner.

### D16. Ship a verified setup-wide default

The proposed addition to the existing `dsh-studio-workflows` configuration is:

```yaml
continuousExecution:
  enabled: true
  maxWriteLanes: 8
```

The feature remains inactive during capability investigation and isolated candidate acceptance.

The setup enables the verified configuration after acceptance.

Existing Workflows configuration fields, reviewer settings, passive review autostart, checkpoint applicability and goal-continuity settings remain intact.

The working-principles section explains how managed execution handles routine dispatch, capacity waits, early standalone assignment, lead-owned task handoffs and reviews.

It preserves the single-agent default for sequential work, existing Team behavior and manual delegation guidance when managed execution is unavailable.

The existing prompt budget remains applicable.

**Rationale.** Setup-wide delivery removes dependence on machine-local configuration and recurring user prompts.

**Alternatives considered.** A machine-local opt-in would leave other installations with the original behavior. A longer mandatory orchestration prompt would retain dependence on model attention.

## Risk posture

- **Deployment model.** A portable DSH setup runs on an owner-controlled machine with local Git repositories, linked sibling worktrees, participating root sessions and potentially concurrent Host processes. External model providers execute through existing authorized DSH runtime facilities. Coordination is limited to participating sessions sharing the applicable repository and Host authentication context.

- **Threat model.** The design includes concurrent legitimate local sessions, stale or duplicate runtime events, model-generated invalid arguments, misleading planner and worker reports, accidental edits to private state, interrupted writes, Host restarts, provider failures, stale approvals and cancellation races. The Host, its existing authentication mechanisms and direct owner event provenance establish authority. A worker, model response, repository document or registry entry cannot independently authorize a consequential action. An arbitrary hostile process controlling the same operating-system account remains outside the existing Host authentication boundary.

- **Shared registry trust.** The Git common-directory registry coordinates participating executions. Its contents require authentication and reconciliation before they can influence authorization, ownership transfer, gate exemptions or recovery. A process lacking the required verification authority must withhold the affected operation. Missing or corrupt state cannot establish that a previous writer has terminated.

- **Data loss.** Data loss includes discarding or overwriting another session's changes, losing unfinished work or uncommitted worktree contents, forgetting an outstanding task or review obligation, releasing a live writer's ownership, losing a durable stop, destroying a recoverable assignment, overwriting an independent task tick or replacing valid approval evidence with stale or fabricated evidence. Duplicate integration that damages accepted repository state is also data loss.

- **Security exposure.** Security exposure includes execution beyond an authenticated owner scope, a write outside the permitted worktree or paths, unauthorized ownership takeover, disclosure of private execution details across workspace boundaries, publication of private runtime records, unintended propagation of private prompts to an unrelated worker and any new scheduling action after an accepted stop. Existing external provider and approval boundaries remain applicable.

- **Disclosure boundaries.** Workers receive only the authorized assignment context and required repository inputs. Workflow and checkpoint projections expose bounded information for the requesting workspace. Foreign executions contribute aggregate capacity information only. Private authorization records, session transcripts, credentials and Host authentication material remain outside tracked artifacts and unrelated execution projections.

- **P1 defect budget.** The target is zero unresolved P1 findings within the changed execution contracts before rollout. This includes capacity and gate interoperability, standalone activation identity, initial scope authorization, review handoff, recovery, observation accuracy and measurable scheduling behavior. Reproducible failures inside the declared risk posture retain P0 severity under the existing rubric. Unrelated hardening findings remain documented with their evidence and follow the existing issue and owner-decision procedure. The posture does not suppress findings or change review-round rules.

## Risks / Trade-offs

| Risk | Mitigation |
| --- | --- |
| DSH cannot activate successors independently of lead activity | Complete Stage 0 before enabling the affected guarantee and document the verified runtime boundary |
| Direct Host activation omits existing lane evidence | Capture assignment identity before dispatch and test confirmed activations against both existing gate paths |
| A standalone worker needs an identifier before the first checkpoint | Bind the deterministic turn checkpoint identity to a verified Host assignment attempt |
| The first registration expands the user's request | Compare it against independent Host-authenticated owner authorization |
| A full writing pool conflicts with lane-assignment gates | Use current authenticated capacity waits in both gate paths |
| Eight inline checkpoint entries omit active or queued work | Bind exact authenticated coverage through the private snapshot and bounded reference |
| Concurrent sessions reserve overlapping work | Coordinate through the Git common directory and retain existing root reservation guards |
| A crash occurs between submission and confirmation | Persist intent before activation and reconcile uncertain children before reassignment |
| A running worker is mistaken for a stalled worker | Use runtime and progress evidence and withhold reassignment while ownership remains uncertain |
| Planner results omit work | Validate against the accepted inventory and retain every uncovered task |
| Decomposition increases model cost | Bound read-only investigation, reuse current plans and measure end-to-end effectiveness |
| Incorrect dependencies serialize independent changes | Distinguish contract availability, implementation readiness and actual shared resources |
| Managed review starts interfere with unrelated changes | Submit scoped named starts through owning contexts and preserve passive autostart settings |
| Worker code and checked task state exist in different checkouts | Transfer exclusive access to the lead and verify the checked section in the actual reviewed sibling |
| Concurrent handoffs overwrite task progress | Serialize lead-owned tick writes and reconcile task identities before integration |
| Repeated findings create review loops | Preserve current verdict coverage and require an eligible correction before another managed round |
| Generated output conflicts across workers | Assign common outputs to controlled integration operations |
| A build interrupts a live review | Treat incompatible builds and live review inputs as mutually exclusive operations |
| Cross-workspace state exposes private information | Project only authorized records and aggregate foreign capacity |
| User stop races with asynchronous callbacks | Persist cancellation generation and recheck it at every admission boundary |
| New scheduling behavior weakens existing gates | Retain authoritative evidence and perform parity and regression checks before retiring any redundant behavior |
| Increased concurrency slows delivery | Compare elapsed time, idle capacity, model consumption and integration overhead against the existing workflow |

## Migration Plan

### Stage 0. Capability verification

- Establish an isolated DSH capability probe.
- Verify activation, parent lifecycle, refill, assignment evidence, reservations, cancellation, recovery and pre-write registration.
- Verify direct owner authorization provenance, standalone activation before the first checkpoint and review handoff to a lead-controlled sibling.
- Record supported behavior and unresolved runtime limitations.
- Freeze shared contracts and controlled fixtures.
- Commit the change directory and shared contract files before dispatching independent implementation lanes.

### Stage 1. Continuous execution of known plans

- Introduce the execution registry and scope actions.
- Implement independent authorization and first-call scope validation.
- Implement worktree preparation, ownership reservations and confirmed worker activation.
- Add authenticated standalone start bindings.
- Add event-driven capacity refill, verified capacity waits and periodic reconciliation.
- Establish durable stop and conservative recovery behavior.
- Keep the new policy disabled in the shipped setup.

### Stage 2. Automatic planning and decomposition

- Inventory accepted units and unfinished tasks.
- Introduce bounded parallel planning and plan validation.
- Release independent work incrementally.
- Support early shared-contract preparation and verified dependency transitions.

### Stage 3. Delivery lifecycle

- Integrate lead-owned task handoffs and scoped managed review requests.
- Return findings to accountable owners.
- Coordinate integration and completion evidence.
- Integrate verified capacity and assignment snapshots with both lane gates.
- Expose confirmed execution observations to existing checkpoint and timeline surfaces.
- Verify all existing gate and ownership behavior.

### Stage 4. Bottleneck optimization and rollout

- Add outcome-based bottleneck remedies and bounded semantic investigations.
- Measure scheduling latency and avoidable idle capacity.
- Run single-change, multi-change, failure, recovery and stop acceptance scenarios.
- Exercise the eight-live-plus-one-waiting close and automatic refill sequence.
- Exercise standalone dispatch before a checkpoint and independent sibling handoffs through current review PASS.
- Compare representative delivery effectiveness against the existing behavior.
- Enable the verified defaults through the setup source and regenerate published artifacts.
- Update working principles and operational documentation.

### Rollback

Disable `continuousExecution.enabled` through the existing Workflows configuration while preserving all unrelated configuration values.

Prevent new managed admissions and retain execution records, pending obligations and existing worktrees.

Reconcile active assignments, pending handoffs and capacity waits before returning affected work to ordinary manual orchestration.

Existing review evidence, checkpoint gates, goals and repository contents remain available.

A published rollback follows the repository's existing version-downgrade procedure.

No rollback operation clears Harness homes, resets unrelated changes or removes unfinished worktrees.

## Open Questions

- Which measured workload characteristics would justify changing the initial eight-writer setup limit after representative deployment data becomes available?
- Which observed bottleneck patterns justify additional semantic investigation beyond the initial event-driven and bounded analysis policy?

Neither question blocks the initial implementation. Runtime capability verification is a required Stage 0 decision.
