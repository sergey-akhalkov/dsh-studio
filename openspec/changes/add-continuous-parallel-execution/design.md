# Design

## Context

The [proposal](proposal.md) describes the delivery problem and intended outcomes.

The repository already establishes substantial parts of the desired execution policy.

- `workflows` owns review execution, checkpoint enforcement, work-progress checks, lane assignment and verification gates.
- `work-checkpoints` defines structured lane plans, ownership, worktree roots, authenticated decisions and executed bottleneck remedies.
- `goal-continuity` supervises root goals and preserves user-stop decisions within its existing continuation limits.
- `session-coordinator` resolves coordination questions among eligible roots within one Host and workspace.
- `openspec/config.yaml` requires early commitment of shared contracts and permits independent work once its required inputs are available.
- The shipped setup enables parallel checkpoint enforcement and periodic checkpoint requests while keeping `reviewAutostart: false`.
- `plugin-backlog` contains dedicated implementation planning and worktree preparation patterns with its own approvals and execution limits.

The existing implementation does not guarantee continuous discovery of parallel work.

`evaluateLaneParity` in `packages/plugin-workflows/src/host/gates.ts` evaluates declared headings and allows a turn without implementation changes or task ticks. `checkpointLaneIssue` in `packages/plugin-workflows/src/host/parity.ts` evaluates declared checkpoint lanes. Neither mechanism independently reconstructs all work remaining under the owner's request.

The existing checkpoint start resolvers in Workflows and goal continuity look for ordinary plan identities or lanes in an existing checkpoint record. A scheduler must support authenticated assignments before the first checkpoint and for lanes discovered after a checkpoint.

The checkpoint mechanism accepts eight inline lanes. Its shipped notification interval is 40 steps, and the substantial-pause threshold is four tool calls with the applicable write requirement. These thresholds cannot provide the required continuous assessment cadence.

The DSH subagent runtime exposes activation, lifecycle observations, cancellation and delivery options. Its default `maxActiveSubagents` is eight children per tree. Local children, external children, planners, reviewers and other descendants share that capacity.

Parent delivery can notify a resident direct parent, including an idle parent. It cannot restore an offline parent. Caller delivery provides no parent notification. Fresh activation requires an appropriate live parent. Reusing an existing child can involve message delivery without a new activation event.

Existing Host authentication provides tamper evidence for supported model-mediated write paths. It does not establish a general security boundary against arbitrary same-user shell or `run_code` execution.

These constraints require explicit capability verification, complete outcome accounting, recurring semantic assessment and separate treatment of assignment, continuation and completion evidence.

## Goals / Non-Goals

### Goals

- Make continuous parallel execution the verified setup-wide default for eligible implementation work.
- Accept one implementation request without subsequent owner orchestration reminders.
- Account for every unfinished obligation within the complete authorized outcome.
- Reconsider all remaining work at each execution milestone throughout execution.
- Detect newly available opportunities even when an existing plan appears valid, capacity is saturated or no implementation file changed.
- Maintain useful execution concurrency across changes and within individual changes.
- Reuse suitable workers and replace them safely when their capabilities, context or ownership are incompatible.
- Reduce delivery delays caused by unnecessary dependencies, unused capacity, delayed reviews and interrupted workers.
- Preserve existing independent review, authorization, checkpoint and integration requirements.
- Recover safely without duplicate writing ownership or lost obligations.
- Make the reasons for unused capacity, stale assessment and missing continuation observable.
- Evaluate improvements through delivery time, execution overhead, coverage and avoidable idle capacity.

### Non-Goals

- Computing a globally optimal schedule for unknown future work.
- Guaranteeing that a model discovers every theoretically possible decomposition.
- Requiring workers for trivial or genuinely sequential tasks.
- Expanding or silently reducing the owner-authorized outcome.
- Running unrestricted background execution after a user stop.
- Replacing the DSH runtime, goal supervisor, session coordinator or review engine.
- Creating an independent approval store or review protocol.
- Introducing a standalone orchestration application.
- Automatically publishing releases, changing live desktop profiles or granting additional permissions.
- Coordinating unrelated repository clones across machines.
- Making provider availability, model completion time or external service latency deterministic.

## Intake findings

The acceptance baseline uses the following fixed IDs. Requirement names refer to the five deltas in this change.

| ID | Original gap | Decision | Requirement | Checks |
| --- | --- | --- | --- | --- |
| IF-1 | No periodic whole-scope challenge to a coarse plan | D6, D15 | Bounded progress review, Continuous concurrency acceptance | 5.1, 5.3, 5.4, 11.3 |
| IF-2 | Lead ticks and review handoffs can stall after close or restart | D10, D13 | Managed lead continuation | 1.3, 6.2, 7.1 |
| IF-3 | Eight writers can starve analysis and review in an eight-child tree | D7 | Shared runtime capacity | 1.4, 4.2 |
| IF-4 | Optional `execution_begin` leaves shell and `run_code` writes unguarded | D1, D3 | Automatic scope registration | 1.1, 2.1 |
| IF-5 | Partial registration can hide work at goal completion | D3, D12 | Managed outcome guard | 2.1, 8.4 |
| IF-6 | One OpenSpec section cannot represent independent subsets | D4 | Execution child lanes | 5.2, 7.1 |
| IF-7 | Eight live writers and a ninth queued make the start remedy impossible | D7, D12 | Managed capacity deferral | 8.2, 8.3 |
| IF-8 | Resolvers and gates miss late, overflow and non-capacity-blocked lanes | D8, D12 | Standalone start binding, Bounded managed checkpoint coverage | 4.3, 8.2 |
| IF-9 | Reuse lacks a protocol distinct from fresh activation | D8 | Worker reuse, Confirmed activation | 1.4, 4.3 |

## Decisions

### D1. Verify the complete execution lifecycle before enabling unattended behavior

Stage 0 uses a throwaway `DSH_HOME`, an isolated Git workspace, fake changes, controlled assignments and a controlled provider where deterministic timing is required.

Record the actual running Host version, runtime capabilities, relevant configuration and observed outcomes. The installed development dependency alone cannot establish production support.

The capability probe covers the following cases.

| Area | Required observation |
| --- | --- |
| Owner provenance | Direct owner events can be distinguished from model output, injected context, delegated messages and user-role settlement notices |
| Automatic intake | Structured actions, ordinary implementation prompts and eligible goals produce complete authorization records without relying on `execution_begin` |
| Pre-write enforcement | Every reachable managed write channel is intercepted, confined or disabled before exposure |
| Fresh activation | `SubagentRuntime.startActivation()` starts an authorized worker with a verified sibling `cwd` |
| Lifecycle identity | Parent, child, run, start, acceptance, completion, cancellation and failure observations correlate with the intended assignment |
| Successor dispatch | A successor starts while the lead is busy, waiting or between turns after a valid intermediate close without a lead tool call or additional root wake |
| Resident continuation | A compatible resident child accepts and begins a new assignment without another activation |
| Cold continuation | A supported cold resume restores the intended child, verifies its actual context and accounts for runtime capacity |
| Replacement | An incompatible or non-continuable worker can be replaced only after verified release of its previous ownership |
| Assignment evidence | Both existing start resolution paths recognize scheduler-owned assignments before and after checkpoints, including overflow and execution children |
| Repository coordination | Competing linked worktrees and participating sessions cannot obtain overlapping ownership or exceed the repository limit |
| Runtime capacity | The default eight-child tree can sustain six writing children, one assessment and one reviewer under controlled conditions |
| Review pressure | Multiple named review admissions retain existing engine behavior under shared runtime pressure and transient activation rejection |
| Idle lead | Caller-owned completion is followed by a verified authorized lead turn when lead-exclusive work becomes due |
| Offline parent | An offline parent is either restored through a supported authorized route or retained as an explicit unsupported continuation state |
| Restart | A recoverable Host restart preserves pending assessment, assignments, lead obligations, authorization and cancellation |
| Complete delivery | Worker completion proceeds through exclusive handoff, lead tick, named review, findings, correction, PASS and another execution wave |
| Cancellation | Stop prevents new admissions and queued execution messages during preparation, activation, assessment, continuation, review and recovery |
| Teardown | Disposal, drain, plugin lifecycle transitions and supported shutdown sequences create no unintended work |

Exercise both parent and caller delivery. Test an active goal and an ordinary request without a goal separately.

The probe distinguishes observed runtime capabilities from proposed adapter behavior. A committed result identifies the tested runtime, entry point, operation, positive and negative controls and unresolved limitations.

Independent verified mechanisms may be implemented behind disabled configuration while capabilities remain unresolved. Required deployment paths cannot pass unattended acceptance through a warning, documentation change, model reminder or manual recovery step.

A missing required capability withholds the affected operation. Missing automatic intake, continuous assessment, safe assignment, protected capacity or lead return on a required deployment path prevents setup-wide enablement.

While the committed qualification result is negative, the Host refuses `continuousExecution.enabled: true`, the shipped setup keeps the feature disabled, and no configuration or manual acceptance claim can enable it. Only a positive isolated running-Host qualification replaces that decision.

**Rationale.** Existing child activation support establishes only part of the execution lifecycle. The complete owner-visible outcome also depends on lead-exclusive work and safe recovery.

**Alternatives considered.** Inferring unattended execution from the review executor leaves parent lifecycle, resource conflicts and handoff behavior unverified. A model-driven retry loop preserves dependence on lead attention.

### D2. Place the scheduler inside the Workflows Host

The scheduler and shared Host contracts (`contracts.ts`) belong under `packages/plugin-workflows/src/host/execution/`, inside the composite project's `src/host` root and include set. Use NodeNext `.js` import paths. Add `lib/execution/*.js` and `lib/execution/*.d.ts` to `files` in `packages/plugin-workflows/package.json`. The setup generator matches a single directory per pattern, so the existing top-level globs miss these modules.

It integrates with existing Host services through `index.ts`, `tools.ts`, `subagent-adapter.ts`, `lane-roots.ts`, `lanes.ts`, review admission, gate evaluation and the existing observation pipeline.

| Component | Responsibility |
| --- | --- |
| Lead agent | Interpret intent, resolve semantic dependencies, make architectural decisions and own task ticks |
| Execution scheduler | Maintain the authorized inventory, require assessments, coordinate resources, dispatch and recover work |
| Unit owner | Deliver the accepted outcome and retain responsibility for outstanding obligations |
| Assessment worker | Examine remaining authorized work and produce structured decomposition and bottleneck proposals |
| Implementation worker | Execute one accepted assignment within its permitted scope and deliver verified work |
| Workflows review engine | Determine review eligibility, execute reviews and verify evidence |
| Goal continuity | Supervise authorized goals and preserve continuation restrictions |
| Session coordinator | Resolve eligible cross-root coordination questions within its existing authority |
| User | Determine scope, completion boundary and decisions requiring owner authority |

The scheduler remains an execution responsibility of Workflows. It consumes authenticated evidence from the existing authorities.

The checkpoint mechanism remains non-waking. The goal supervisor retains its existing supervision boundary. The session coordinator retains its existing workspace, Host and advisory decision boundaries.

**Rationale.** Workflows already observes the relevant lifecycle events and owns the gates that determine whether execution can complete.

**Alternatives considered.** A separate orchestration plugin would introduce additional synchronization and authority boundaries. Extending goal continuity or repurposing the session coordinator would expand their established responsibilities.

### D3. Automatically register the complete authorized outcome

An execution represents one accepted outcome, its completion boundary and its owning execution context.

Structured implementation entry points register the scope automatically. For ordinary implementation requests, the Host establishes intake from authenticated owner events before making managed implementation writes available.

The `execution_begin` action remains available for explicit registration, reconciliation and inspection of resolved scope. Its absence cannot suppress automatic intake or recurring assessment.

#### Independent authorization source

The permitted authorization sources are:

- A direct owner message observed through the authenticated root-session event stream.
- A structured implementation action selected through an existing trusted interface.
- An authenticated answer to a Host-issued clarification identifying the proposed scope and completion boundary.

A user-role message alone is insufficient. Parent settlement notices, subagent messages, injected context and coordinator messages do not establish direct owner provenance.

The existing optional intent classifier can assist recognition. Its classification, confidence and reason cannot establish authority or complete outcome coverage.

For a named OpenSpec change the Host resolves its accepted plan, verified owned paths and applicable completion obligations. For an explicit active-change selector it captures the `openspec list --json` inventory at authorization time.

An explicit request to implement a change establishes the `implement` boundary unless the owner also authorizes a broader outcome.

For an authorized standalone task, the Host records the requested outcome, independently identifiable deliverables, verification expectations and canonical repository-relative write paths.

Where interpretation requires semantic assistance, a bounded read-only interpretation produces a proposed outcome inventory. The Host compares that proposal with the complete authenticated owner event and applicable accepted artifacts. Unresolved target, omission, path or completion ambiguity remains an intake obligation.

The Host requests clarification only for the specific unresolved owner decision. Independent work already covered by valid authorization continues.

Existing requirements for written plans, owner approval and consequential operations remain applicable.

#### Authorization record

The Host-authenticated record contains the following fields.

| Field | Meaning |
| --- | --- |
| `authorizationId` | Stable identity of the accepted authorization |
| `sourceKind` | Direct owner event, structured owner action or authenticated clarification |
| `sourceEventId` | Host-observed initiating event identity |
| `rootSessionId` | Authorized root session |
| `originTurn` | Turn associated with the accepted request |
| `repositoryId` | Canonical repository identity |
| `workspaceId` | Owning workspace identity |
| `goalEpoch` | Applicable goal identity and epoch, when present |
| `scopeRevision` | Monotonic revision of the accepted scope |
| `scopeKind` | Selected changes, active-change snapshot or standalone task |
| `outcomeDigest` | Identity of the complete authorized outcome and its restrictions |
| `outcomes` | Independently identified requested deliverables and their acceptance obligations |
| `units` | Resolved authorized unit identities |
| `allowedPaths` | Canonical maximum write scope for each unit |
| `planDigest` | Accepted implementation plan and ownership identity where applicable |
| `completion` | Authorized completion boundary |
| `parallel` | Effective delegation restriction |
| `generation` | Current authorization and cancellation generation |

Private source content and authentication material remain outside tracked files.

The plan digest binds task identities, ownership and relevant scope-defining artifacts. Ordinary checkbox progress and publication of applicable approval evidence do not expand accepted scope.

The Host revalidates the record before admission, scope revision, recovery and consequential operations.

#### Complete coverage

The accepted inventory is independent of the model's declared lanes.

If the owner requests A, B and C, the accepted inventory contains all three. An `execution_begin` proposal containing only A cannot replace that inventory. The Host returns `SCOPE_INCOMPLETE` with bounded identification of the missing obligations.

A proposed subdivision can release A independently when authorized. B and C remain accounted for as unplanned, blocked or otherwise unfinished.

Only an authenticated owner revision may remove an accepted obligation, add work or extend the completion boundary. A completed obligation remains represented by its authoritative evidence.

A changed scope-defining plan requires reconciliation against the accepted boundary. Existing assignments are retained only where current authority, ownership and input identity remain valid.

#### Pre-write enforcement

Before registration, the Host permits the read-only discovery and clarification operations needed to establish scope.

The capability matrix covers direct editing tools, shell execution, `run_code`, delegated tools, subprocess-capable operations and other reachable mutation channels for the selected execution context.

Each managed channel requires one of the following verified controls:

- A Host pre-execute check enforcing the current authorization and actual destination.
- A runtime-enforced confinement boundary limiting the operation to accepted scope.
- Removal or disabling of the unsupported capability before the managed context receives it.

A shell command-pattern matcher cannot establish general write confinement. Post-write Git inspection can detect a discrepancy and initiate recovery, but cannot establish pre-write enforcement.

When an entry point cannot establish these controls, it remains outside qualified managed execution. The Host reports the limitation and withholds managed admission for that route.

For direct editing tools, the Host pre-execute check normalizes every target path and requires it to remain inside both the current owner authorization and, for a worker, the confirmed assignment's write scope. A root or confirmed writer targeting any outside, escaped or aliased path is denied before execution. Without a matching current authorization, the write is withheld until registration resolves it.

Until runtime confinement is verified, opaque shell and code channels are withheld for managed sessions rather than trusted to a command-pattern matcher. Their admission remains closed until confinement is proven or the capability is removed from the managed context.

The scheduler does not silently classify an unregistered implementation as managed or present manual guidance as equivalent enforcement.

#### Model-facing actions

| Action | Required inputs | Result |
| --- | --- | --- |
| `execution_begin` | `scope`, `completion` | Execution identity, scope revision, resolved inventory and effective policy |
| `execution_status` | `executionId` | Read-only execution status |
| `execution_stop` | `executionId` | Durable cancellation state and preserved work information |

`execution_begin` accepts an optional `parallel` restriction.

Supported scope forms are:

- `{"kind":"changes","changes":["add-example"]}`
- `{"kind":"active_changes"}`
- `{"kind":"task","description":"Authorized standalone task","paths":["packages/plugin-example/"]}`

Completion boundaries are `implement`, `archive` and `integrate`. Each includes its applicable existing verification obligations. A requested boundary cannot independently authorize an operation requiring additional owner approval.

The Host rejects unauthorized expansion with `SCOPE_NOT_AUTHORIZED`, incomplete registration with `SCOPE_INCOMPLETE`, unresolved owner decisions with `OWNER_DECISION_REQUIRED` and obsolete revisions with `SCOPE_REVISION_STALE`.

Failures contain `ok: false` and an `error` object with `code`, `message`, `executionId`, `laneId`, `retryable`, `requiresOwner` and `details`.

The existing bounded tool transport remains applicable.

**Rationale.** Independent authorization and completeness checks protect both sides of the accepted outcome. They prevent unauthorized expansion and loss of requested work through partial registration.

**Alternatives considered.** Repository discovery alone can include unrelated work. Model-issued registration alone allows omissions. A dedicated owner orchestration command would preserve the original usability problem.

### D4. Separate outcomes, units, execution lanes and assignment attempts

An execution contains accountable work units. Each unit contains one or more execution lanes.

An assignment represents one physical attempt to execute a lane, including a continuation attempt on an existing child.

| Entity | Stable responsibility |
| --- | --- |
| Execution | Accepted authorization, complete outcome and completion boundary |
| Outcome | Independently identifiable owner-requested result |
| Unit | One accountable delivery unit, usually an OpenSpec change |
| Plan lane | Existing OpenSpec level-2 section or applicable fallback identity |
| Execution lane | Independently assignable work with explicit prerequisites and ownership |
| Assignment | One accepted worker activation or continuation attempt |
| Assessment | One required reconsideration of a captured remaining inventory |
| Bottleneck | A persistent obstacle and its attempted remedies |

A unit retains its accountable owner across worker replacement. A unit may include several independently owned writing lanes.

Execution states are `planning`, `running`, `blocked`, `recovering`, `stopping`, `stopped`, `completed` and `failed`.

Lane states are `planned`, `ready`, `capacity_wait`, `reserved`, `preparing`, `starting`, `running`, `blocked`, `awaiting_review`, `needs_correction`, `awaiting_integration`, `recovering`, `completed`, `failed` and `cancelled`.

Each lane records its identity, unit, kind, current state, owner, task coverage, permitted write paths, dependencies, assignment, worktree identity and base revision.

An awaiting-review lane can release writing capacity while retaining logical responsibility for corrections and preserving its worktree.

#### Execution children within an OpenSpec section

The existing plan identity remains `<change>#<n>`.

The scheduler may partition the remaining work of one plan lane into execution children with distinct stable, bounded identifiers valid under the existing lane identifier grammar.

An execution child records:

- Execution and scope revision.
- Parent plan key and current heading fingerprint.
- Stable child identity and partition revision.
- Covered task identities or explicit deliverable subsets.
- Canonical permitted write paths and mode.
- Prerequisites and resource claims.
- Accountable unit owner and current assignment owner.
- Child fingerprint and assignment history.

Two children can cover different deliverable subsets of one task only when their outputs and write ownership are independently verifiable. The enclosing task remains unchecked until all its required subsets and checks are complete.

The partition must account for the entire unfinished parent scope. Overlapping write subsets require consolidation or explicit dependency ordering.

The original plan lane becomes an aggregate for the partitioned work. It receives no additional broad writing assignment while its children own that scope.

A proposed split of a running lane first requests a verified relinquishment of the affected scope. The scheduler records completed work, commits, pending changes and outstanding obligations. It then atomically replaces the broad reservation with verified child reservations or retained ownership records.

An active writer cannot be displaced merely because a new decomposition appears preferable.

The original review unit remains the checked tasks of the existing level-2 section. Execution children never create independent task-review units or substitute for section-level evidence.

**Rationale.** A work obligation can outlive a worker context and can become independently divisible after its original plan was accepted.

**Alternatives considered.** Using only the heading identity prevents safe subdivision. Automatically editing `tasks.md` to expose every scheduling decision would change accepted plan identity and review applicability.

### D5. Coordinate reservations through private repository-local state

Resolve the Git common directory with `git rev-parse --path-format=absolute --git-common-dir`.

The proposed shared coordination paths are:

```text
<git-common-dir>/dsh-studio/execution/state.json
<git-common-dir>/dsh-studio/execution/state.lock
```

The registry contains execution metadata, outstanding obligations, resource reservations, assignment attempts, authorization references, assessment deadlines, coverage identities, capacity waits, cancellation generations and recovery state.

Conflicting updates are serialized across processes. State transitions use atomic persistence and verified ownership.

The registry carries a monotonic state generation. Admission decisions and gate snapshots bind that generation and the applicable execution revision.

The shared registry provides coordination facts. Authorization, checkpoint evidence, review approval and confirmed worker identity require validation against their respective Host authorities.

An unsigned, inconsistent, stale or unreadable record cannot establish permission to write, resume, suppress a gate or take over another assignment.

Existing `.dsh/lane-roots.json` reservations remain authoritative for applicable lane-root guards. The scheduler coordinates repository-wide capacity and scope reservations with those guards.

A writing assignment requires successful completion of both applicable reservation checks. Failure or ambiguity prevents dispatch.

The registry stores only required execution information. Private transcripts, credentials and unrelated workspace contents are excluded.

| Information | Authority |
| --- | --- |
| Requested work | Host-authenticated owner authorization and accepted OpenSpec scope |
| Repository state | Git and filesystem observations |
| Execution assignment | Scheduler registry and confirmed runtime observations |
| Review approval | Existing authenticated Workflows evidence |
| Continuity and user stop | Existing applicable owner and continuity signals |

**Rationale.** Linked worktrees share Git repository identity while maintaining separate working directories. A common coordination location permits atomic repository-level reservation decisions.

**Alternatives considered.** A process-local queue cannot coordinate separate Hosts. A registry inside each working tree permits conflicting reservations across linked checkouts. A shared external service would introduce an unnecessary deployment dependency.

### D6. Require recurring semantic assessment of the whole remaining outcome

Every active execution has a mandatory assessment cycle independent of ordinary lane-gate applicability, checkpoint thresholds and optional model prompts.

#### Assessment triggers

The Host records a durable assessment obligation at each of the following milestones.

| Trigger | Required action |
| --- | --- |
| Accepted implementation intake | Inventory and decompose all authorized work |
| Root turn close attempt | Reconsider the complete remainder before resolving managed close obligations, including turns without edits or ticks |
| Checkpoint submission | Reconsider the complete remainder using the proposed facts and current authenticated observations |
| Worker completion, exit or failure | Reconcile delivered work and reconsider the remaining inventory |
| Review result | Reconsider corrections, newly available work and remaining review obligations |
| Resource release | Reconsider compatible dispatch, previously constrained splits and bottleneck remedies |
| Contract or dependency change | Re-evaluate consumers and challenge obsolete dependencies |
| Integration transition | Reconcile combined work, evidence and newly available capacity |
| Goal creation, material change or scope revision | Reconcile the complete authorized outcome and invalidate incompatible proposals |
| Recovery or restored execution context | Reconstruct pending work and require a current assessment |
| Progress-review expiry | Reconsider all remaining work even without other events |

Use `continuousExecution.assessmentIntervalSeconds` (default 900) as the maximum quiet gap per execution. The owner's experience places drift toward serial work within roughly 15 minutes. [Session retro](../../../docs/plugins.md) flags width at most one over an episode of at least 40 steps or 20 active minutes. It misses a serial tail after initial overlap. The shipped 40-step checkpoint notice has no fixed duration. These signals give a planning estimate. No historical drift distribution is available in this evidence.

Fifteen minutes is the longest interval within that estimate and precedes the time threshold by five active minutes. At 900 seconds, 3,600 / 900 = 4 timer checks per quiet active hour instead of 60 at one minute (93.3% fewer). Total token savings depend on events, retries and actual usage.

Arm at intake. Initiate every milestone immediately and set the next quiet deadline one interval after each distinct initiation, including expiry. Persist it across restarts. Polls, retries, unchanged output, busy workers and saturation cannot push it back. Count coincident expiry and event IDs in one capture when both precede its snapshot. Earlier uncovered triggers retain their deadlines.

Disarm on stop, completion or loss of authority. Suspend the quiet timer when the Host verifies that only an authenticated owner decision or a verified external wait remains. Retain outstanding evidence and observe release. Reassess immediately on authorized release and rearm for active work. An internal queue or an unexplored split cannot justify suspension.

A user stop, withdrawn authority or applicable continuation prohibition takes precedence over new execution actions.

#### Assessment identity and scheduling

Each trigger receives a monotonic event identity and observation time.

An assessment captures:

- Execution identity, revision and cancellation generation.
- The complete accepted outcome and current scope digest.
- The included trigger identities and oldest outstanding trigger time.
- The authoritative unfinished inventory.
- Current task, Git, ownership, dependency, capacity, review and recovery observations.
- Previous decomposition, rejected alternatives and unresolved bottlenecks.

Multiple pending events may share one assessment only when captured before its input snapshot is frozen.

An event arriving after capture requires another pass. A running assessment cannot silently absorb a later event into a stale result.

The Host initiates the assessment when the milestone occurs. Admission delay, provider execution and result validation are measured separately.

Within 60 seconds of the oldest uncovered trigger the Host records either validated coverage or an observable overdue assessment with its cause, outstanding coverage and bounded recovery action.

Retries, ordinary reconciliation, duplicate observations, Host restart and unchanged results cannot reset the original deadline.

Five-second Host reconciliation detects missed events and overdue work. Neither polling nor the 60-second coverage diagnostic initiates periodic model calls.

Completion of the assessment's own internal worker releases capacity and triggers ordinary dispatch reconciliation. It does not recursively generate another semantic assessment solely because the assessment worker ended. A separately observed change in authorized work, reusable capacity for ordinary work or dependencies remains a real milestone.

#### Semantic examination

Each assessment examines every unfinished outcome and obligation, including:

- Units lacking a usable plan.
- Units with an apparently current plan.
- Previously accepted sequential lanes.
- Active broad assignments and their remaining subsets.
- Blocked and capacity-waiting work.
- Work awaiting a shared contract, owner decision, review, correction, verification or integration.
- Delivered work whose evidence is incomplete.
- Unregistered or uncovered portions of the original request.

The assessment must answer the following questions for the remaining work.

1. What requested outcomes and verification obligations are still unfinished?
2. Which parts can proceed independently now?
3. Which existing lanes can be safely divided further?
4. Which dependencies still require completed behavior, and which require only an available contract?
5. Which ownership or shared-output constraints are genuine?
6. Which compatible existing workers can accept new assignments?
7. Which newly independent parts require additional workers?
8. What currently limits delivery, and which authorized action can remove that limitation?
9. Which proposed remedies failed to release their dependents?
10. What evidence or event will cause each retained constraint to be reconsidered?

The assessment produces structured results containing the following fields.

| Field | Meaning |
| --- | --- |
| `assessmentId` | Stable assessment attempt identity |
| `triggerIds` | Captured milestone identities |
| `scopeRevision` | Applicable authorization revision |
| `inputDigest` | Current outcome and execution evidence identity |
| `coveredObligations` | Exact examined obligation identities |
| `proposedPartitions` | New or revised execution lanes and task subsets |
| `retainedConstraints` | Concrete dependency, authority, ownership or resource reasons |
| `alternatives` | Considered independent execution routes and their disposition |
| `bottlenecks` | Current limiting causes and affected obligations |
| `actions` | Authorized assignments, remedies, handoffs or decision requests |
| `releaseConditions` | Observable conditions for reconsidering constraints |
| `uncovered` | Outstanding assessment gaps and reasons |
| `nextReviewAt` | Host-verified next deadline or null with the reason and release condition while suspended |

A valid result gives each unfinished obligation an independently assignable route, a concrete justified constraint with a release condition or an explicit unresolved gap. A confirmed or active assignment establishes only the executor; it never substitutes for decomposition or a justified limitation. Completeness separately requires disjoint decomposition or a specific constraint with an unlock condition, including while all writing slots are occupied.

A bare declaration of sequential work, repetition of a heading, reference to an existing plan or statement that every slot is busy cannot establish that further decomposition is impossible.

A resource constraint can explain immediate admission delay. It cannot establish that the authorized work has already been adequately decomposed.

#### Bounded planning

By default the Host dispatches bounded read-only assessment work through the configured `reviewers.flash` route (shipped `provider: spawn`, `model: deepseek-flash`, `reasoningEffort: max`). Verify the effective route, bound input, output, runtime and retries, account for D7 child capacity and validate each unit independently. This grants no review authority. If the required route is unavailable, retain a visible gap with bounded recovery. Never silently substitute the lead or Codex reviewer.

A planner receives only authorized task descriptions, relevant repository inputs, current progress and its required assessment context.

The Host validates membership, scope coverage, revision identity, ownership compatibility, prerequisites, task subsets and proposed write boundaries.

A slow planner cannot create a global barrier. Independently verified ready work enters scheduling immediately.

Equivalent auxiliary investigations may be deduplicated within the same assessment. An earlier assessment cannot satisfy a later mandatory milestone solely because the underlying Git or plan digest is unchanged.

If implementation delegation alone is forbidden, the lead implements and permitted read-only assessment and independent review remain available. A full child ban permits assessment only in the authorized lead context. If independent review requires a child, record a blocked authority conflict under D10.

A verified localized task can retain one lane. Its assessment records the actual constraint or absence of independently verifiable work without requiring an unnecessary planning wave.

#### Close and completion interaction

The Host captures a managed close or checkpoint milestone once per logical attempt. It can suspend or re-evaluate that attempt against the resulting evidence without recursively creating another milestone for its own internal retry.

A validated assessment can release ready work without awaiting unrelated results.

A pending or overdue assessment remains an execution obligation. It cannot establish final completion.

When independent reconciliation proves that every accepted obligation is settled, the Host records an assessment of the empty remainder synchronously. A `done` checkpoint or final close therefore cannot create an endless sequence of assessment workers.

#### Mandatory continuous-concurrency acceptance

The controlled fixture contains one or more changes with a known complete outcome inventory and a separate expected opportunity schedule.

The initial plan intentionally omits later opportunities. The scheduler receives ordinary implementation evidence from which those opportunities can be discovered. The expected partitions remain private to the test oracle.

The fixture executes at least three stages.

1. **Initial fan-out.** Six compatible writing lanes start in one admission pass. A substantial remaining section initially has a legitimate shared prerequisite.
2. **Later saturated split.** A worker result or committed contract makes two disjoint subsets of that section independently possible while writing capacity remains occupied. The next assessment discovers and records both subsets, verifies safe ownership transfer and queues any subset that cannot yet run.
3. **Later unchanged-plan split.** After another wave, earlier remaining-work evidence permits an additional safe subdivision. No new heading, task tick, owner instruction or checkpoint is supplied. The progress deadline forces fresh analysis of the retained coarse lane and discovers that subdivision.

The controlled runtime keeps unrelated work active long enough to verify actual overlap.

The test checks:

- Complete coverage of the original outcome inventory at every assessment.
- A validated assessment or explicit failure for every required trigger.
- Discovery of both hidden opportunities at their first applicable assessments.
- Safe relinquishment before any overlapping reassignment.
- Actual confirmed assignment of every newly eligible independent subset at its first compatible opportunity.
- Concurrent execution across later waves.
- Preservation of the original review unit.
- Zero lost obligations, duplicate writers and unauthorized actions.
- No owner scheduling reminders.

The test must fail independently when any of the following mutations is introduced:

- Assess only at intake.
- Skip assessment when all writing slots are occupied.
- Skip assessment on an unchanged plan digest.
- Reuse the initial sequential explanation indefinitely.
- Discover a split but leave a compatible worker idle.
- Remove an original outcome from the inventory.
- Count a submitted assignment as confirmed execution.

A successful initial fan-out, an empty original queue or final PASS records alone cannot pass this acceptance test.

**Rationale.** The required behavior is continued discovery and execution of useful work throughout delivery. A scheduler limited to replaying declared lanes cannot detect later opportunities.

**Alternatives considered.** Prompt-only reflection is discretionary. Checkpoint-only planning misses short turns and long operations. Unbounded continuous model execution creates unnecessary cost. A bounded mandatory cycle with evidence and explicit overdue state provides a measurable contract.

### D7. Use event-driven, work-conserving scheduling with two capacity limits

The scheduler responds to scope changes, planning results, worker lifecycle events, resource changes, committed contracts, dependency releases, review outcomes, integration results and authorized owner decisions.

Each pass:

1. Verifies current authorization and cancellation generation.
2. Reconciles runtime, Git, reservations and review evidence.
3. Updates unfinished obligations, assessment deadlines and dependencies.
4. Identifies compatible ready work.
5. Calculates repository and runtime capacity separately.
6. Selects a compatible set of assignments.
7. Reserves the selected work atomically.
8. Initiates the assignments without awaiting unrelated results.
9. Records verified capacity waits for remaining eligible work.
10. Evaluates outstanding assessment and bottleneck actions.
11. Persists and publishes observed progress.

Overlapping passes are serialized or coalesced without losing pending work.

The scheduler considers resource compatibility, downstream work unlocked, critical-path impact, waiting time, preparation cost and fairness between active executions.

For a small candidate set, it prefers a useful compatible combination over an unnecessarily restrictive individual assignment when that improves delivery.

#### Repository writing capacity

The initial repository ceiling is eight concurrent writing lanes across participating sessions sharing the Git common directory.

Reserved and active writing ownership count once against that ceiling. The lead may own at most one runnable writing lane and consumes applicable writing capacity.

Read-only planning, assessment and review activity consume no repository writing slots.

Stricter applicable job, provider, authorization and resource limits remain effective.

#### Shared runtime capacity

The DSH child pool is a separate constraint.

The scheduler accounts for the effective per-tree limit and observed local, external, materializing, resident, pending, stopping and cleanup-held children.

A fresh activation or cold resume requires available runtime capacity. A resident continuation reuses its existing runtime slot while requiring a new verified assignment attempt.

For a tree with configured limit `L`, observed and pending child occupancy `U`, and active or reserved qualifying assessment and review occupants, the scheduler calculates the additional headroom needed to preserve:

- One assessment or semantic planning opportunity.
- One review opportunity.

An occupant already performing the corresponding role satisfies that role's reservation. The scheduler does not double-reserve it.

New writing children may consume only capacity remaining after these reservations and existing commitments.

Additional optional planning cannot consume the last reserved review opportunity. Auxiliary investigations cannot displace mandatory assessment.

The initial setup retains the DSH default shared pool policy. An otherwise empty default eight-child tree therefore permits at most six newly activated writing children while protecting the two required opportunities.

The repository limit remains eight. It can be reached across compatible participating trees or in a verified environment with sufficient per-tree capacity.

The capacity probe also exercises an isolated twelve-child tree to establish the single-execution eight-writer scenario with analysis and review headroom. It does not silently increase the shipped global runtime limit.

The Host re-evaluates effective limits when configuration or occupancy changes. Existing live children are never displaced to satisfy a reduced limit.

#### Review admission and pressure

All eligible distinct review units receive immediate named starts through the existing Workflows engine.

The scheduler imposes no review concurrency limit, engine waiting list or admission timeout.

The runtime can reject a provider attempt with `ACTIVATION_LIMIT_REACHED`. The existing review retry policy remains authoritative, including its initial 5,000 millisecond delay.

The scheduler records separately:

- Eligibility to named engine admission.
- Admission to provider attempt.
- Provider attempt to actual runtime start.
- Transient failures and retry delays.

The five-second review admission target measures actual successful engine admission. The reserved-review controlled test additionally requires recorded runtime activation within five seconds of eligibility.

A transient runtime rejection cannot be reported as a successful activation or hidden through admission statistics.

If unrelated descendants or a burst of mandatory reviews consume the protected capacity, the scheduler withholds additional writing admissions, records actual pressure and prioritizes overdue mandatory assessment when capacity becomes available.

Existing review authority remains independent.

#### Verified capacity waits

A lane enters `capacity_wait` only when all actual work prerequisites are satisfied and the current admission pass establishes that compatible capacity is exhausted.

The Host records:

- Execution identity and scope revision.
- Owning root session and workspace.
- Lane identity, fingerprint and mode.
- Required resource class.
- Effective repository and runtime limits.
- Current occupying assignments, reservations and applicable headroom.
- Registry generation and queue membership.
- First waiting time and release condition.

The Host verifies that the referenced reservations remain applicable and collectively consume the relevant capacity.

`capacity_wait` supplies no live-worker evidence, completion evidence, bottleneck remedy or serial resource decision.

A model cannot create the state by declaring a lane blocked or writing a reason into a checkpoint.

When a compatible resource becomes available, the Host invalidates the affected wait, initiates immediate admission and schedules the applicable assessment.

A failed preparation, expired reservation or lost worker observation requires reconciliation. An uncertain activation remains subject to D13.

**Rationale.** Repository writing ownership and runtime child activation represent different resources. Separate accounting preserves useful concurrency without consuming the capacity required to discover additional work or obtain reviews.

**Alternatives considered.** Treating eight writing slots as eight always-available child slots can starve reviews and planners. Increasing an unrelated global child limit without runtime evidence changes deployment behavior. Fixed waves leave resources idle behind slow workers.

### D8. Preserve lane identity and distinguish activation from continuation

Writing workers use sibling worktrees.

Proposed naming is:

```text
<repository-parent>/wt-<executionId>-<laneId>
lane/<executionId>/<laneId>
```

The Host validates generated identifiers, destination containment, branch identity, base revision and existing worktree contents.

A new assignment follows this sequence.

1. Select an eligible worker or fresh activation.
2. Reserve the lane, writing capacity and compatible write scope.
3. Prepare or verify the authorized sibling worktree.
4. Obtain the applicable existing lane-root reservation.
5. Capture the exact tag, fingerprint, execution child identity and assignment attempt.
6. Persist intent and any required standalone binding.
7. Submit the activation or continuation through the existing adapter.
8. Confirm the actual runtime identity, acceptance and working directory.
9. Settle the live assignment using the existing ownership checks.

#### Exact tag representation

Plan-bound assignments retain exactly one `lane-tag: <change>#<n>`.

Ad-hoc assignments retain exactly one `checkpoint-lane: <checkpointId>/<laneId>`.

Ordinary model starts retain the existing name or description check.

DSH runtime child names follow the runtime's legal name grammar. The adapter carries the exact tag in the authenticated assignment description or corresponding captured Host start metadata.

The Host records the tag before submission and correlates it with the actual runtime attempt. A prompt-only tag, catalog entry, predicted identifier or unconfirmed child supplies no assignment evidence.

For execution children, the captured tag identifies the existing parent plan key. The authenticated binding additionally identifies the exact child and partition fingerprint.

The evidence adapter resolves both identities before either gate evaluates the assignment. One child cannot satisfy a sibling sharing its parent tag.

#### Worker selection

Prefer an existing worker when all of the following hold:

- Its runtime identity and membership are verified in the authorized tree.
- The provider supports continuation.
- Its previous assignment has settled or relinquished conflicting ownership.
- Its effective capabilities and restrictions remain appropriate.
- Its actual working directory and authorization are compatible.
- Its retained context can safely support the proposed work.
- It has no conflicting pending input or assignment.

An incompatible child, external single-run provider or unverifiable retained context requires a fresh worker after safe ownership transfer.

The preference for reuse cannot delay a compatible assignment indefinitely or prevent necessary fresh activation.

#### Fresh activation

The adapter records the assignment attempt, expected parent, requested root, lane fingerprint and cancellation generation before `startActivation`.

A successful activation requires verified runtime evidence for the actual `childId`, `runId`, parent, accepted work and working directory.

A provider acknowledgment without a matching runtime observation remains pending.

#### Resident continuation

The Host issues a new assignment attempt through the supported runtime continuation mechanism, including `sendMessage` where verified.

The new attempt records the existing child and run identities, delivery identity, exact assignment metadata, intended work, verified root and cancellation generation.

Message acceptance alone cannot establish an assignment.

The Host observes the intended member claiming the delivered work or an equivalent verified runtime transition associated with the specific attempt. It checks that the actual active run and working directory match the assignment.

The continuation consumes no second child slot and produces no synthetic activation event.

A continuation can satisfy managed assignment evidence. It cannot satisfy a checkpoint `worker_start` remedy requiring a subsequent actual start.

#### Cold continuation

A supported cold resume obtains the required runtime capacity and verifies the restored member, actual run identity, effective restrictions, authorization and worktree.

Historical membership or an old run identifier cannot establish current execution.

When restoration is unsupported, fails or cannot reconstruct a verified context, the scheduler retains recovery responsibility and considers a fresh worker after establishing safe release.

#### Standalone and late assignments

The existing `checkpointIdFor(sessionId, turn)` provides a deterministic checkpoint identity for an originating root turn.

Before standalone dispatch, the Host records an authenticated binding containing:

| Field | Meaning |
| --- | --- |
| `executionId` | Active managed execution |
| `scopeRevision` | Authorized execution revision |
| `rootSessionId` | Owning root session |
| `originTurn` | Turn establishing the assignment |
| `checkpointId` | Deterministic identity for that session and turn |
| `laneId` | Stable standalone lane identity |
| `owner` | Declared non-lead owner |
| `scope` | Canonical permitted lane paths |
| `mode` | Applicable lane mode |
| `fingerprint` | Current lane fingerprint |
| `assignmentId` | Durable assignment attempt |
| `root` | Verified assigned worktree root |
| `generation` | Applicable authorization and cancellation generation |

The binding additionally records the applicable runtime attempt identities when confirmed.

Workflows `goalCheckpointLane` and `laneStartTarget`, together with goal-continuity `laneStartOf`, consult the same authenticated assignment source for managed work.

This source covers pre-checkpoint assignments, execution children, authenticated overflow and newly discovered lanes missing from the latest inline record.

The Host retains the authentic prior checkpoint unchanged. A new lane receives its own current binding and enters the next genuine checkpoint's coverage.

The binding cannot create a checkpoint file, establish a checkpoint digest or represent a successful model checkpoint call.

A valid ordinary checkpoint record remains authoritative for ordinary checkpoint-tagged starts. An early binding cannot override a contradictory authenticated record.

A changed owner, scope, mode, root, plan identity, partition, stale attempt or exited child invalidates the affected assignment evidence.

**Rationale.** The existing tag grammar provides continuity with current gates. New assignment attempts provide the additional identity needed for execution children and reused workers.

**Alternatives considered.** Encoding colon tags in runtime child names conflicts with the runtime grammar. Treating every message as a new activation fabricates evidence and overcounts capacity. Waiting for the first checkpoint introduces an avoidable scheduling barrier.

### D9. Release dependencies at the earliest verified revision

The dependency graph distinguishes `contract_committed`, `implementation_ready`, `review_passed`, `integrated`, `resource_released` and `owner_decision_received`.

A shared interface can become a short contract-preparation lane.

The agreed contract and required change artifacts are committed before dispatching consumers that depend on them.

Consumers become eligible when the necessary revision is available in their checkout. Work requiring completed behavior remains blocked until its implementation prerequisite is satisfied.

Every recurring assessment rechecks the necessity and current state of these dependencies.

A historical dependency, obsolete serial note or previously shared resource cannot indefinitely constrain work after its release condition is satisfied.

Common mutable artifacts and generated setup outputs receive explicit ownership or a serialized integration operation.

Path overlaps are resolved through decomposition, ownership consolidation or dependency ordering. Shared resources retain existing `resource:` semantics.

The lead remains the sole owner of task checkbox changes for managed OpenSpec execution. Workers retain the existing prohibition against ticking `tasks.md`.

**Rationale.** Waiting for complete producer implementations unnecessarily extends the critical path when interfaces are sufficient.

**Alternatives considered.** Speculative work against uncommitted interfaces risks incompatible implementations. Serializing entire changes because they share one artifact wastes independent execution opportunities.

### D10. Drive lead-owned handoffs and scoped review requests

The shipped `reviewAutostart: false` setting remains effective for passive change-event and turn-close triggers.

Managed execution submits concrete, scoped review start requests through the owning Workflows start path when accepted execution work becomes eligible.

These requests use existing definition and unit selectors in the applicable owning context. The scheduler issues all eligible requests before awaiting their results.

The scheduler does not submit an unrestricted workspace-wide `all: true` call for a smaller execution scope.

Existing explicit batch starts remain available outside managed scheduling.

#### Durable lead obligations

The Host records lead-exclusive work independently of a currently open root turn.

Examples include:

- Semantic decisions that the assessment worker cannot make.
- Acceptance of a changed ownership partition.
- Verification of a completed implementation handoff.
- Task checkbox changes.
- Reconciliation of conflicting task documents.
- Review correction decisions.
- Authorized integration decisions.

Each obligation carries its execution revision, responsible root, required input identity, action, admission state, attempt, observed result and release condition.

The Host uses the verified continuation route established in Stage 0.

For a busy lead, the scheduler retains the obligation and delivers it at the next authorized opportunity without creating an overlapping root turn.

For an idle resident lead, the scheduler uses a supported Workflows execution delivery path shown to obtain an authorized turn and observes acceptance of the actual obligation.

For an active goal, existing goal supervision determines whether another goal round may be admitted. The scheduler cannot bypass an exhausted round or resume budget, pending owner decision, no-effect stop, goal epoch restriction or user stop.

A permitted goal resume must be followed by verified execution of the intended lead action. A resume request or notice alone supplies no completed handoff evidence.

For an offline or restarted parent, a supported restoration route must re-establish the correct authorized execution context. A parent settlement notice cannot establish restoration.

If delivery, restoration or permitted continuation remains unavailable, the obligation stays pending or blocked with its actual reason. The execution cannot claim unattended completion.

The scheduler deduplicates pending wake attempts and checks cancellation before delivery and after any asynchronous return.

It never fabricates an owner message, silently adopts a goal or transfers lead authority to a worker.

#### Worker-to-lead review handoff

The implementation worker completes its assigned behavior and narrow verification, commits its authorized implementation changes and reports:

- Assignment and lane identity.
- Worktree identity and branch.
- Base and implementation revisions.
- Completed task identities and deliverable subsets.
- Changed paths.
- Verification commands and observed results.
- Remaining obligations and known risks.

The worker does not tick `tasks.md` or publish review approvals.

The scheduler verifies the report against Git, the current plan and observed execution evidence.

The handoff then follows this sequence.

1. Confirm that the writing worker exited or relinquished write access through a verified runtime transition.
2. Preserve the sibling worktree and transfer its exclusive write reservation to the authorized lead operation.
3. Verify the worktree root, branch, implementation revision, task identities, plan fingerprint and applicable checked-task baseline.
4. Confirm that implementation and required narrow checks justify the requested task tick.
5. Have the lead apply the specific checkbox change in `openspec/changes/<change>/tasks.md` inside the verified sibling.
6. Record the lead-owned tick and resulting revision through existing attributable write and Git mechanisms.
7. Re-read the sibling's task document and resolve the checked review unit using the existing task or section resolver.
8. Verify that every checked task in the resolved review unit has its required implementation inputs in that checkout.
9. Submit the scoped review through a verified Workflows execution context bound to the handed-off sibling.
10. Capture the reviewed input identity and allow independent review and ordinary approval publication.
11. Preserve the implementation, tick and published portable evidence for controlled integration.

The lead serializes task-document writes for a change. Independent reviews can run concurrently once their respective handoffs are complete.

The transfer remains subject to the one-lead-lane limit, existing worktree guards and applicable resource restrictions.

The Host verifies the review workspace through its actual execution context. A path supplied only in model arguments cannot establish the review input root.

A checkbox present only in the lead's original checkout does not make the worker sibling eligible.

A missing checked task, changed implementation revision, incompatible plan, unrelated dirty content or unresolved writing ownership prevents review submission for that handoff.

When another sibling already contains accepted changes to the task plan, the lead reconciles relevant task identities and checked coverage before the next tick. An implementation-dependent checkbox cannot be propagated into a checkout lacking its corresponding code.

Two workers completing independent sections of one change produce independently reviewable sibling checkouts.

Multiple execution children of the same section require reconciliation of the applicable implementation subsets in one verified review checkout. The section resolver continues to cover every checked task in that section. The scheduler cannot manufacture a review unit per execution child.

The integration operation combines compatible implementation changes, checkbox changes and authentic portable approval records. It revalidates task identity, reviewed coverage and current evidence against the combined result.

#### Review authority

The managed request path preserves:

- Definition start permissions.
- Direct owner confirmation where required.
- Current review unit identity.
- Existing live coverage and deduplication.
- Reviewed-input digests and checked-task coverage.
- Review retry and settlement rules.
- Independent reviewer requirements.
- Existing verdict thresholds and approval publication.

Execution cannot manufacture permission or erase settled findings. When mandatory independent review needs a child, a full child ban blocks the unit with `OWNER_DECISION_REQUIRED` until authenticated owner resolution permits an independent route. No child, self-review, waiver or completion is allowed under that conflict.

Return settled `FINDINGS` to the accountable owner. A code-only fix leaves historical section coverage intact. Require a new verified assignment against the retained or reconciled worktree, an exclusive handoff tied to the settled run and findings, a committed content change to affected code against the reviewed snapshot, passing targeted checks and lead verification in the owning checkout. Revalidate the unchanged checked set and task text and the corrected input before requesting review.

Use the existing explicit named `workflows start` for that unit exactly once per settled run, unit and corrected content digest. Persist intent and reconcile concurrent manual starts, live or interrupted runs and published verdicts before retry. Unchanged input, unrelated changes or an unsupported fix claim cannot trigger a round. Preserve historical PASS, ordinary eligibility for changed tasks, independent verdicts and all permission checks.

Review results trigger the next whole-scope assessment even when another lane remains active.

**Rationale.** Continuous delivery depends on actual lead participation at specific boundaries. Durable obligations and verified return prevent a completed worker from becoming an indefinitely unprocessed handoff.

**Alternatives considered.** Global review autostart changes unrelated behavior. Parent notifications alone fail for caller delivery and offline parents. Worker-owned ticks conflict with existing assignment authority.

### D11. Detect bottlenecks at every assessment and verify remedies

Each material bottleneck records:

- Stable cause identity.
- Affected outcomes and lanes.
- First observation.
- Last confirmed progress.
- Responsible owner.
- Attempted remedies.
- Expected release condition.
- Observed outcome.
- Next reconsideration deadline.

Every mandatory assessment examines under-decomposition, unnecessary dependencies, idle capacity, stalled assignments, shared resource contention, missing lead participation, delayed reviews and integration congestion.

The scheduler examines coarse assignments even when all writing slots are occupied.

It first considers deterministic authorized actions, including:

- Dispatching ready work.
- Reusing compatible workers.
- Reconciling satisfied prerequisites.
- Releasing verified obsolete reservations.
- Preparing shared contracts.
- Prioritizing dependencies with substantial downstream impact.
- Obtaining a safe ownership handoff.
- Submitting overdue eligible reviews.
- Returning outstanding corrections to their owner.

Where semantic examination is required, the Host obtains a bounded read-only assessment.

A productive long operation can remain active when its observed progress supports that conclusion. Unchanged task headings or elapsed time alone cannot establish progress or worker failure.

Initiating a remedy records an attempt. The bottleneck remains open until the expected release condition is observed.

An ineffective remedy preserves the cause's original age and requires another route or an explicit unresolved constraint.

A genuine owner decision remains subject to existing question review, decision authentication, assumption policy and continuation rules. Independent authorized work proceeds while the decision is pending.

**Rationale.** Measuring outcomes prevents repeated scheduling activity from appearing to improve delivery when the limiting condition remains unchanged.

**Alternatives considered.** Investigating only spare capacity misses opportunities under saturation. Suppressing all unchanged-state analysis allows coarse plans to survive indefinitely.

### D12. Preserve checkpoint and continuity boundaries

Managed execution supplies bounded, confirmed assignment and bottleneck observations to the existing checkpoint request mechanism.

The model remains responsible for the authenticated `work_checkpoint` call, verified facts, semantic assessment and applicable decisions.

An earlier confirmed worker assignment can satisfy current assignment evidence while it remains live and matches the applicable fingerprint. It cannot satisfy a later `worker_start` remedy requiring a subsequent actual start with the correct checkpoint and bottleneck identifiers.

A queued reservation never becomes worker evidence.

#### Shared gate snapshot

The scheduler provides a Host-authenticated snapshot for the current root session and execution revision.

The snapshot binds:

- Execution and authorization identities.
- Root session, workspace and repository.
- Current scope and cancellation generations.
- Relevant registry generation.
- Effective repository and runtime capacity.
- Complete authorized outcome coverage.
- Current plan and execution child identities.
- Confirmed assignments and fingerprints.
- Pending and uncertain attempts.
- Verified `capacity_wait` entries and their occupying resource references.
- Other dependency-blocked work.
- Planning and assessment obligations.
- Handoffs, correction, verification, review and integration obligations.

The Workflows plan gate, including `evaluateLaneParity`, and the checkpoint gate, including `checkpointLaneIssue`, evaluate the same current snapshot.

The ordinary plan gate retains its existing applicability and fail-open behavior. The separate mandatory assessment path runs even when ordinary lane parity reports nothing.

The scheduler expands managed children into their exact execution identities before assignment evaluation. It checks every child independently and resolves its original plan key.

Both gates retain applicable ownership, mode, root, path overlap, dependency cycle, serial resource and one-lead constraints.

A verified capacity wait removes only the immediate missing-assignment obligation for the affected lane. Genuine non-capacity blockers retain their actual prerequisites.

An unavailable, inconsistent or stale snapshot cannot grant an exemption. The Host reconciles the affected state and applies ordinary checks to remaining dispatchable unassigned work.

The close path rechecks the relevant state generation before accepting the result. A concurrent capacity release or assignment change causes reconciliation and a fresh evaluation.

Assessment bookkeeping alone does not invalidate an otherwise identical checkpoint projection. Material changes to membership, ownership, evidence or authority do.

#### Bounded checkpoint representation

The existing limit of eight inline `work_checkpoint.lanes` entries remains unchanged.

The checkpoint includes confirmed live assignments before any queued work. The Host produces an authenticated coverage reference outside the model-supplied lane array.

The reference includes:

| Field | Meaning |
| --- | --- |
| `executionId` | Managed execution identity |
| `scopeRevision` | Current authorized scope revision |
| `snapshotGeneration` | Verified material execution snapshot generation |
| `inventoryDigest` | Complete outstanding obligation coverage |
| `queuedCount` | Number of capacity-wait lanes |
| `queuedDigest` | Ordered verified queue identities and fingerprints |
| `liveOverflowCount` | Confirmed live lanes exceeding the inline bound |
| `liveOverflowDigest` | Ordered overflow assignment identities and fingerprints |
| `remainingCount` | Other unfinished non-inline obligations |
| `remainingDigest` | Ordered identities, states and applicable evidence of those obligations |

The Host binds the reference to the authenticated checkpoint record and its existing write-time digest.

Exact membership remains in the private execution snapshot. The model cannot supply or override the reference.

When the confirmed live set fits within eight entries, every live worker must appear inline.

When the live set exceeds eight entries, the Host determines the required inline and overflow sets consistently. Required lead and checkpoint-referenced lanes receive inline priority within existing input constraints. The remaining live identities use stable lane-identity order.

The Host expands the logical verification set before checking live-worker coverage, fingerprints, ownership, dependencies and overlaps.

A missing or relabelled required worker cannot be hidden by choosing different inline entries or claiming overflow.

The checkpoint derives remaining work from unfinished inline lanes and every authenticated non-inline obligation. Its bounded summary includes pending counts without embedding an unbounded queue.

A model-supplied ninth inline lane remains invalid.

#### Verified capacity deferral

A saturated execution can reach an intermediate close with no immediately executable useful bottleneck action.

The model records a genuine `continue` checkpoint naming the capacity-limited work, its owner, bottleneck identity and intended future `worker_start`. The Host resolves the pending target through the current authenticated queue reference.

A Host-owned waiting disposition is available only when Workflows owns `retro` and legacy checkpoint automation is off.

The Host verifies all of the following:

1. The pending start belongs to the current authorized execution.
2. Its work prerequisites are satisfied.
3. Current occupants exhaust compatible capacity.
4. No useful authorized alternative remedy or compatible assignment can proceed.
5. No unrelated remedy, decision, review, progress or safety obligation is being waived.
6. The current assessment supports the disposition.
7. The release condition, next assessment deadline and a separate capacity evidence expiry within 60 seconds are recorded.

The disposition permits an intermediate waiting close without consuming a refusal or claiming executed remedy evidence.

The pending action remains outstanding. The bottleneck's age remains intact.

The disposition expires on release, changed evidence or authority, capacity evidence expiry or the next assessment deadline, whichever comes first. Recheck saturation locally and require fresh authenticated evidence for any further wait. Expiry alone cannot trigger a model call or renew a wait on assertion. A real release triggers immediate dispatch and assessment.

A pending `worker_start` requires a confirmed actual start after the declaring checkpoint call with its checkpoint and bottleneck IDs. A resident message, reservation or earlier activation supplies no proof.

If only assignment membership changes before the same logical close, refresh coverage with a fresh authenticated checkpoint. Bind the original call ID, sequence and digest, checkpoint ID, bottleneck ID, action, target fingerprint and confirmed attempt and start sequence to the new digest in Host evidence. Both gates verify the latest record and live membership, then check ordering against the original declaration for that same action only. Keep the original immutable. A changed action, scope, authority, target or close attempt, or unverifiable lineage, gets no credit. Never carry a deferral or waive effect, age or decision checks.

The Host does not initiate a lead wake solely to repeat the same verified capacity wait. Existing goal supervision independently applies its continuation and no-effect rules.

A capacity deferral cannot excuse a pending owner decision, an actionable stale bottleneck or a missing independent remedy.

#### Saturated execution example

In a verified execution context with sufficient runtime headroom, groups 2 through 9 have eight confirmed writing assignments and group 10 is ready.

The scheduler records group 10 as `capacity_wait`.

The model records the eight live lanes. The Host attaches the authenticated queue reference and verifies the pending start for group 10.

When no other useful action is available and the other close obligations hold, the gates permit an intermediate waiting close.

When a writer releases compatible capacity, the Host invalidates the wait, initiates the assignment exactly once and schedules another whole-scope assessment.

At the default eight-child runtime limit, the corresponding single-tree test uses six writing children, reserved assessment and review capacity, and another waiting writing lane.

These cases test the same waiting and refill contract under different verified resource limits.

#### Independent completion guard

The managed outcome guard applies from accepted intake, including pending registration.

Before persisting `work_checkpoint` with `outcome: done`, marking an execution completed or accepting `update_goal` with `action: complete` for linked work, the Host independently verifies:

- Current owner authorization and applicable goal identity.
- Complete coverage of every accepted outcome.
- No missing, unchecked or unverified required task.
- No incomplete planning or assessment obligation.
- No pending, live, uncertain or recovering assignment requiring further work.
- No unresolved correction, handoff, decision or capacity wait.
- Current authoritative verification and review evidence.
- Every applicable synchronization, archive and integration obligation.

An unreadable or unverifiable required source leaves the completion guard unresolved.

This guard is separate from the existing goal-completion involvement and task-review guard in `engine-gates.ts`. The existing guard retains its own applicability, including its behavior when `task-review` is absent.

The managed guard considers only linked authorized work. Unrelated changes and unrelated goals retain ordinary behavior.

A refusal prevents publication of a false completion record and preserves the previous authenticated checkpoint.

The ordinary checkpoint refusal cap and fail-open rules remain applicable to their respective mechanisms. An UNCHECKED close supplies no managed completion evidence.

**Rationale.** Complete authenticated coverage reconciles bounded checkpoint transport with an expanding execution inventory. Explicit waiting preserves honest intermediate closes and leaves the underlying obligation intact.

**Alternatives considered.** Increasing the inline limit merely moves the conflict. Inventing a worker start, dependency or user decision weakens evidence. Relying on checked tasks alone can lose unregistered outcomes.

### D13. Make recovery conservative and stop authoritative

Assignment attempts persist before external activation or continuation.

Recovery reconciles existing child observations, current Git state, worktree ownership, review evidence, parent identity, assessment obligations and execution authorization.

An exited worker's successor receives the verified revision, remaining tasks, evidence, outstanding reviews and next action.

An uncertain activation or continuation remains reserved until runtime evidence establishes whether reassignment is safe. A timeout alone cannot establish worker termination or non-delivery.

A message accepted before interruption may remain unclaimed. Recovery verifies observed execution and current ownership before retrying.

Recovery attempts are bounded. Exhausted recovery leaves an observable unresolved obligation and a release condition.

The Host reconstructs capacity waits, standalone bindings, execution children, lead handoffs and assessment deadlines only from verified current execution state.

A missing or corrupt registry cannot establish that the repository is free of active writers.

An accepted stop:

1. Persists a new cancellation generation.
2. Disables further admissions for the execution.
3. Revokes applicable queued execution and gate messages.
4. Requests cancellation of owned active operations.
5. Preserves worktrees, uncommitted work and outstanding evidence.
6. Prevents late events from scheduling additional actions.

Every dispatch, assessment, retry, continuation, review submission, task handoff and integration rechecks cancellation before starting.

A stopped execution cannot automatically resume after restart. Continuing its remaining work requires renewed authorization.

Existing applicable user-stop, goal-stop, block-review and continuation restrictions take precedence over scheduling.

**Rationale.** Duplicate writers and unintended continuation are more damaging than temporarily withheld uncertain work.

**Alternatives considered.** Blind retry after an activation or delivery timeout can start conflicting work. Automatic cleanup on interruption can destroy recoverable changes.

### D14. Serialize shared integration and preserve verification

Integration into the same authorized target is serialized.

Independent implementation continues during integration when repository and runtime conditions permit.

Lane-level verification remains narrow. Required generated outputs are produced through existing generation and build commands.

The integration owner reconciles each handed-off implementation revision, its lead-owned task changes and its applicable portable approval records.

Combining sibling worktrees preserves independently completed tasks and detects conflicting plan changes.

The integration owner re-evaluates current review coverage after combining the work.

A build that could interrupt a live review waits until safe execution is possible. Independent writes can proceed when the reviewer uses an appropriate frozen snapshot. Live-input fallback retains existing write restrictions.

The final integration batch receives one full gate on its pinned revision. A later code or artifact revision invalidates that gate's applicability.

The scheduler verifies all applicable synchronization, review, archive and integration obligations before marking the execution complete.

The `implement` boundary does not authorize an archive or merge. The `archive` boundary retains applicable intake and approval gates. The `integrate` boundary retains exact-pair managed merge authorization and current head verification.

No execution boundary grants release or publication permission by itself.

**Rationale.** Parallel preparation and serialized mutation of shared targets reduce contention and preserve evidence applicability.

**Alternatives considered.** Concurrent mutation of one integration target increases merge races. Running the full repository gate independently for every worker multiplies cost and can interrupt reviews.

### D15. Reuse existing observability surfaces and measure delivery

Existing Workflows and timeline views expose bounded execution progress.

The projection contains:

- Scope coverage and completion state.
- Running, ready, capacity-waiting and blocked work.
- Accountable owners and bounded worktree identities.
- Repository writing capacity and shared runtime occupancy.
- Reserved assessment and review capacity.
- Current and overdue assessment triggers.
- Last validated coverage and next review deadline.
- Newly proposed partitions and retained constraints.
- Actual activation, resident continuation or cold-resume evidence.
- Pending lead obligations and continuation availability.
- Review admission, runtime activation and integration activity.
- Limiting dependencies, attempted remedies and observed outcomes.
- Pending owner decisions.

The requesting workspace sees its own execution records. Other participating workspaces contribute aggregate resource pressure without exposing private execution details.

Status reads cannot initiate scheduling, recovery, assessment or review execution.

The scheduler measures:

| Measurement | Definition |
| --- | --- |
| Decision latency | Compatible availability to admission decision |
| Preparation time | Reservation to verified checkout readiness |
| Provider startup | Submission to confirmed actual execution |
| Assessment latency | Oldest captured trigger to validated assessment |
| Assessment coverage | Examined authoritative obligations divided by all outstanding obligations |
| Assessment cost | Timer and event counts, actual route, attempts, retries and input/output tokens by cause. Charge mixed captures once to events and mark unknown usage explicitly |
| Assessment yield | Validated splits that reach overlapping execution per 1,000 assessment tokens, by cause when usage is known |
| Discovery latency | First applicable opportunity evidence to validated split |
| Review admission | Eligibility to successful named engine admission |
| Review startup | Eligibility to actual reviewer activation |
| Lead return | Lead obligation becoming due to observed authorized action |
| Integration wait | Verified delivery to authorized target integration |
| Avoidable idle capacity | Compatible unused writing slots multiplied by time with additional authorized ready work |
| Delivery overhead | Planning, retries, model consumption and integration cost |
| Delivery time | Accepted intake to verified completion boundary |

Three compatible unused slots with three ready lanes for ten seconds produce thirty avoidable slot-seconds.

A genuine dependency wait contributes no avoidable slot-seconds.

A verified capacity wait contributes no avoidable slot-seconds while compatible capacity remains exhausted. Once that capacity becomes available, avoidable admission delay contributes to the measurement.

An unsupported capability, overdue assessment or missing continuation remains visible as a delivery limitation. Such failures cannot be excluded from acceptance by relabelling them as ordinary dependency waits.

The controlled local targets are:

- p95 scheduling decision latency of at most two seconds.
- Maximum reconciliation interval of five seconds.
- p95 named review admission latency of at most five seconds.
- Verified reviewer activation within five seconds in the reserved-review controlled case.
- Immediate milestone initiation and a maximum active quiet gap of the configured interval (900 seconds by default). A controlled quiet hour after intake has four expiries at 900, 1,800, 2,700 and 3,600 seconds. Suspended and terminal periods have none.
- Validated coverage or an explicit overdue assessment within 60 seconds of the oldest uncovered trigger.
- Complete semantic assessment coverage and discovery of every expected opportunity in the controlled acceptance fixture.
- Zero duplicate writers, lost obligations and unauthorized post-stop admissions.

Compare matched workloads against existing behavior. Measure active time from first writer overlap to the first drop to at most one writer while independent work remains runnable. Measure time to restored overlap. Report runs without drift separately. Compare useful splits, avoidable slot-seconds and delivery time against total token cost before tuning.

**Alternatives considered.** Counting workers alone cannot establish useful parallelism. A standalone dashboard would introduce another product surface without improving scheduling guarantees.

### D16. Ship a verified setup-wide default

The proposed addition to the existing `dsh-studio-workflows` configuration is:

```yaml
continuousExecution:
  enabled: true
  maxWriteLanes: 8
  assessmentIntervalSeconds: 900
```

Validate the interval in the Workflows Host as an integer from 1 through 900 seconds inclusive. Default only an omitted field to 900 and reject invalid values by full field name. Document it in `docs/workflows.md` and set it explicitly in `packages/setup/defaults.yml` at verified rollout. The shipped feature stays inactive during probes and isolated acceptance.

The writing limit is a repository ceiling. The actual number of concurrent workers depends on verified shared runtime capacity, reserved headroom, stricter job limits and compatible authorized work.

The setup retains existing Workflows configuration fields, reviewer settings, passive review autostart, checkpoint applicability and goal-continuity settings.

The existing DSH child pool policy remains unchanged.

The working-principles section explains how managed execution handles automatic intake, repeated decomposition, assignment reuse, capacity waits, early and late standalone assignment, lead-only task handoffs and reviews.

It preserves the single-agent default for sequential work, existing Team behavior and manual delegation guidance when managed execution is unavailable.

Every policy rendering, including its footer, remains within 6,300 UTF-8 bytes and 1,575 estimated tokens.

Detailed scheduling policy, evidence schemas and runtime limitations belong in Host behavior and operational documentation.

**Rationale.** Setup-wide delivery removes dependence on machine-local configuration and recurring owner prompts.

**Alternatives considered.** A machine-local opt-in leaves other installations with the original behavior. A longer mandatory orchestration prompt retains dependence on model attention.

## Risk posture

**Deployment model.** A portable DSH setup runs on an owner-controlled machine with local Git repositories, linked sibling worktrees, participating root sessions and potentially concurrent Host processes. External model providers execute through existing authorized DSH runtime facilities.

**Threat model.** The design covers concurrent legitimate local sessions, stale or duplicate runtime events, invalid model-generated arguments, misleading planner and worker reports, accidental edits to private state, interrupted writes, Host restarts, provider failures, stale approvals and cancellation races.

The Host, its existing authentication mechanisms and direct owner event provenance establish authority. A worker, model response, repository document or registry entry cannot independently authorize a consequential action.

An arbitrary hostile process controlling the same operating-system account remains outside the existing Host authentication boundary. A managed model context exposing unrestricted opaque execution without verified confinement cannot claim pre-write enforcement.

**Shared registry trust.** The Git common-directory registry coordinates participating executions. Its contents require authentication and reconciliation before influencing authorization, ownership transfer, gate exemptions or recovery.

**Data loss.** Data loss includes discarding or overwriting another session's changes, losing unfinished work or uncommitted worktree contents, forgetting an outstanding outcome, task or review obligation, releasing a live writer's ownership, losing a durable stop, destroying a recoverable assignment, overwriting an independent task tick or replacing valid approval evidence with stale or fabricated evidence.

**Security exposure.** Security exposure includes execution beyond authenticated owner scope, a write outside permitted paths or worktree, unauthorized ownership takeover, disclosure across workspace boundaries, publication of private runtime records, unintended propagation of private prompts to an unrelated worker and any new scheduling action after an accepted stop.

**Disclosure boundaries.** Workers receive only the authorized assignment context and required repository inputs. Workflow and checkpoint projections expose bounded information for the requesting workspace. Foreign executions contribute aggregate capacity information only.

**P1 defect budget.** The target is zero unresolved P1 findings within the changed execution contracts before rollout. Reproducible failures inside the declared risk posture retain P0 severity under the existing rubric. Unrelated hardening findings follow the existing issue and owner-decision procedure. The posture does not change review-round rules.

## Risks / Trade-offs

| Risk | Mitigation |
| --- | --- |
| Initial planning is followed by sequential execution | Require whole-scope assessments at every milestone and bounded expiry |
| A valid coarse plan remains accepted indefinitely | Re-examine existing partitions and serial explanations even with unchanged inputs |
| Full writing capacity hides future split opportunities | Require assessment under saturation and retain newly discovered work in the queue |
| Continuous assessment creates an endless feedback loop | Separate internal assessment settlement from external milestones and synchronously verify an empty remainder |
| Assessment repeatedly misses a real split | Reject unsupported conclusions, retain explicit gaps and enforce the hidden-opportunity acceptance fixture |
| Assessment cost exceeds scheduling benefit | Bound auxiliary planning, measure consumption and compare matched delivery workloads |
| Lead cannot return after intermediate close | Require actual lead action through a verified authorized route and block unsupported rollout |
| Default child capacity starves planners and reviewers | Reserve headroom separately from the eight-writer repository ceiling |
| Review retry delay obscures activation failure | Measure admission, actual activation and retries independently |
| Free-form implementation bypasses registration | Intercept owner intake independently and qualify every reachable mutation channel |
| A partial scope silently drops owner work | Preserve an independent complete outcome inventory and check it before completion |
| One section cannot represent several assignments | Bind distinct execution children to the original plan key and preserve section review authority |
| Splitting an active assignment displaces a writer | Require verified relinquishment and atomic ownership transfer |
| Reused workers supply no activation event | Verify a new continuation attempt and actual claim without inventing a start |
| Saturated checkpoints demand impossible action | Permit authenticated expiring deferral with outstanding remedy and preserved age |
| Eight inline entries omit unfinished work | Authenticate complete private membership and bounded category digests |
| New lanes cannot start after a checkpoint | Resolve current Host bindings independently of the previous inline array |
| Concurrent sessions reserve overlapping work | Coordinate through the Git common directory and existing root guards |
| A crash occurs between submission and confirmation | Persist intent and reconcile uncertain children before reassignment |
| A running worker is mistaken for a stalled worker | Require progress and runtime evidence before ownership transfer |
| Managed review starts interfere with unrelated changes | Submit scoped named starts through owning contexts |
| Worker code and checked tasks exist in different checkouts | Transfer exclusive access and verify the checked section in the actual reviewed sibling |
| Concurrent handoffs overwrite task progress | Serialize lead-owned tick writes and reconcile checked coverage |
| Repeated findings create review loops | Preserve current verdict coverage and require an eligible correction |
| Generated output conflicts across workers | Assign common outputs to controlled integration operations |
| A build interrupts a live review | Treat incompatible builds and live review inputs as mutually exclusive |
| Cross-workspace state exposes private information | Project authorized records and aggregate foreign capacity |
| User stop races with asynchronous callbacks | Persist cancellation generation and recheck every admission boundary |
| New scheduling behavior weakens existing gates | Retain authoritative evidence and perform parity and regression checks |
| Increased concurrency slows delivery | Compare elapsed time, idle capacity, model consumption and integration overhead against the existing workflow |

## Migration Plan

### Stage 0. Capability verification

- Establish an isolated DSH capability probe.
- Verify every required lifecycle and enforcement capability in D1.
- Record positive and negative observations for the actual running runtime.
- Establish the supported entry-point and continuation matrix.
- Freeze shared contracts, controlled clocks, provider fixtures and the independent hidden-opportunity oracle.
- Commit the change directory and shared contracts before independent lane dispatch.

### Stage 1. Continuous execution of known plans

- Introduce the execution registry and automatic scope intake.
- Implement complete authorization and first-call proposal validation.
- Implement worktree preparation, ownership reservations and confirmed worker activation.
- Establish authenticated early and late assignment bindings.
- Implement compatible resident continuation, cold resume and safe replacement.
- Add event-driven refill, separate capacity accounting and periodic reconciliation.
- Establish durable stop and conservative recovery.
- Keep the new policy disabled in the shipped setup.

### Stage 2. Continuous planning and decomposition

- Inventory accepted outcomes and unfinished tasks.
- Introduce mandatory milestone assessments and bounded progress deadlines.
- Validate coverage independently of declared lanes.
- Support execution children and safe partition changes.
- Release independent work incrementally.
- Support early shared-contract preparation and verified dependency transitions.
- Run multi-wave discovery tests and their negative controls.

### Stage 3. Delivery lifecycle

- Integrate durable lead obligations and verified continuation.
- Implement lead-owned task handoffs and scoped managed review requests.
- Return findings to accountable owners.
- Coordinate integration and completion evidence.
- Integrate verified capacity and assignment snapshots with both lane gates.
- Implement bounded capacity deferral and independent completion checks.
- Expose confirmed observations to existing checkpoint and timeline surfaces.
- Verify existing gate and ownership behavior.

### Stage 4. Bottleneck optimization and rollout

- Add outcome-based bottleneck remedies and bounded auxiliary investigations.
- Measure assessment coverage, scheduling latency and avoidable idle capacity.
- Run single-change, thirteen-change, failure, recovery and stop acceptance scenarios.
- Exercise default shared capacity, multi-tree repository saturation and isolated eight-live-plus-one-waiting execution.
- Exercise standalone dispatch before and after a checkpoint.
- Exercise independent sibling handoffs and same-section execution children through current review PASS.
- With live reviews settled, run `pnpm build` before `pnpm gen` so the generator copies current Host and Client output. Verify `pnpm gen:check` and load Workflows directly from the isolated generated setup without workspace fallback.
- Require continuous-concurrency acceptance on that candidate and compare representative workloads with existing behavior.
- Only then enable verified defaults, update working principles and operational documentation and repeat the build, generation and load checks before pinning the integration revision. Repeat acceptance on that revision.

### Rollback

Disable `continuousExecution.enabled` through existing Workflows configuration while preserving all unrelated configuration values.

Prevent new managed admissions and retain execution records, pending obligations and existing worktrees.

Reconcile active assignments, pending handoffs, assessments and capacity waits before returning affected work to ordinary manual orchestration.

Existing review evidence, checkpoint gates, goals and repository contents remain available.

A published rollback follows the repository's existing version-downgrade procedure.

No rollback operation clears Harness homes, resets unrelated changes or removes unfinished worktrees.

## Open Questions

- Which measured workload characteristics justify changing the initial eight-writer repository ceiling after representative deployment data becomes available?
- Which measured assessment costs, drift times and discovery rates justify shortening the default 900-second interval?

These questions concern subsequent tuning. The initial limits and mandatory acceptance conditions are defined above.

Runtime qualification remains a required Stage 0 decision. The planning artifacts specify the required behavior without claiming that the current DSH runtime has already demonstrated it.
