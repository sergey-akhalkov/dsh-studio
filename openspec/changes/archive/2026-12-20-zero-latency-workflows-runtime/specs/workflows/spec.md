## ADDED Requirements

### Requirement: Zero-latency event handlers
DSH event handlers registered by Workflows SHALL perform only bounded in-memory work: validate stop/session/turn generation, update bounded counters or indexes, match a precompiled trigger, enqueue a compact sequenced event, and call `next()` or return a prepared decision. Handlers MUST NOT await filesystem, Git, network, recovery, history verification, due loading, admission or file locks, snapshot creation, digesting, reviewer activation, publication, or another session.

#### Scenario: Ordinary command during blocked background work
- **WHEN** a session executes an ordinary tool while recovery, history verification, Git, snapshot preparation, a worker event, and admission locks are deliberately held unresolved
- **THEN** `agent/pre-step`, `tools/pre-execute`, `tools/execute`, and `tools/result` complete with their own work within the published millisecond budget and the tool proceeds without waiting for those operations

#### Scenario: Close under a large history and held locks
- **WHEN** `agent/turn-stopping` is emitted in a workspace with 2,149 signed runs, a large journal, and held admission and run locks
- **THEN** the handler reads only the current prepared projection and returns within its millisecond budget, either with the prepared gate decision or an immediate safe refusal/steer, never waiting for history, dispatch, or a lock

### Requirement: Handler latency budgets
Each handler SHALL have a measured own-work budget excluding next() and the requested tool execution: pre-step, ordinary pre-execute/execute/result and protected lookup p95 at most 2 ms and max at most 10 ms; turn-stopping p95 at most 5 ms and max at most 15 ms; workflows mutation receipt p95 at most 2 ms, p99 at most 5 ms and max at most 20 ms. A repeatable ceiling breach is P0.

#### Scenario: Sustained load matrix
- **WHEN** the full load matrix (0/12/2,149/10,000 runs, 1/4/8/16 sessions, slow journal, slow Git, held locks, concurrent writer) is replayed in an isolated profile
- **THEN** handler p50/p95/max and event-loop lag stay within budget and no handler has a long tail caused by workflow work outside its own synchronous prefix

#### Scenario: Stop while worker is blocked
- **WHEN** the user stops a turn while the background runtime is blocked on a lock or external operation
- **THEN** handler return and cancellation acknowledgement do not wait for that worker operation, and no side effect is committed for the stopped generation

### Requirement: Background runtime ownership and ordered events
All heavy workflow work SHALL run outside DSH handlers in a plugin background runtime with one coordinator, bounded heavy workers and one normalized state owner per workspace. Each observation SHALL carry an event identity, producer epoch and monotonic per-producer sequence; processing SHALL be ordered per area, idempotent, cancellation-aware and recoverable after restart.

#### Scenario: Reordered or duplicated delivery
- **WHEN** two events for one session are delivered or replayed with the same sequence or a gap
- **THEN** the runtime applies each obligation at most once, preserves causal order within the session, and requests reconciliation for a gap instead of guessing or dropping the trigger

#### Scenario: Worker resumes after a crash
- **WHEN** the host or worker restarts after receiving an event but before publishing its result
- **THEN** unprocessed obligations are replayed from the durable source/outbox without losing a trigger or creating a duplicate run, reviewer, or steer

### Requirement: Durable journal and submitted-versus-accepted semantics
Required observations SHALL move through submitted, persisted, applied and settled with durable HMAC journal segments, checkpoints, producer epochs and per-area watermarks. An in-memory submitted receipt SHALL never be reported as durable; only a persisted entry yields accepted. A sequence gap or queue overflow SHALL invalidate dependent protected authority and require reconciliation; required events MUST NOT be silently dropped, truncated or masked by later events.

#### Scenario: Receipt before durable write
- **WHEN** the host submits a required event and the runtime has not yet persisted it
- **THEN** the receipt reports submitted with durable false, and the runtime reports accepted only after the journal segment is durably written

#### Scenario: Crash with submitted event
- **WHEN** the host crashes after submitting a required event but before the runtime persists it
- **THEN** startup replays the durable DSH source or leaves the affected scope unresolved and refuses dependent protected operations until reconciliation proves their fate

#### Scenario: Event queue overflow or sequence gap
- **WHEN** the bounded intake cannot retain a required event or a producer sequence is missing
- **THEN** the runtime marks the scope for reconciliation, invalidates dependent prepared decisions, and never lets a later sequence authorize a protected action

### Requirement: Bounded background scheduler
Background work SHALL be prioritized as required event persistence/lease work, gate decisions/cancellation, admission/due/publication, snapshot/digest/incremental history, then full reconciliation/retention. The runtime SHALL bound heavy workers, run at most one full Git walk per worktree and one verification per store revision, share a global I/O budget, chunk long work, and serve workspaces/sessions fairly.

#### Scenario: Slow background work saturates resources
- **WHEN** several reviews request snapshots while Git is slow and a large history is cold
- **THEN** required-event persistence, cancellation and gate decisions retain priority, ordinary host handlers stay within budget, and lower-priority work waits or yields

#### Scenario: Multi-hour workload
- **WHEN** the runtime processes repeated sessions, events, snapshots and failed retries for several hours
- **THEN** queues, projections, caches and memory remain bounded and obsolete inactive work is released

### Requirement: Prepared gate authority and fail-closed protected operations
Gate decisions SHALL be prepared in memory with explicit evaluatedThrough, definitions, store, change, session and turn boundaries, operation fingerprint and owner generation. Ordinary tools proceed from the last verified projection. Protected operations SHALL execute only with an exact current ALLOW decision or return structured PENDING/DENY immediately with a reason; missing, stale, failed or unavailable authority NEVER becomes ALLOW.

#### Scenario: Protected command with stale authority
- **WHEN** a user issues an archive, merge, or goal-completion command while definitions are loading, the store revision changed, or a required owner observation is still pending or poisoned
- **THEN** the command returns immediate structured PENDING or DENY with a reason and no protected mutation occurs

#### Scenario: Catalog load failure
- **WHEN** definition loading fails during a cold start
- **THEN** the missing catalog is not treated as an empty catalog, protected commands fail closed immediately, and a later successful load restores prepared authority without a host restart

#### Scenario: Close uses prepared decision
- **WHEN** all events of an open turn have been evaluated by the runtime and the prepared close decision is current
- **THEN** `agent/turn-stopping` returns that decision without re-reading history, Git, or due state; if the decision is behind the latest observed sequence, the handler returns an immediate safe refusal/steer and the runtime catches up in the background

### Requirement: Two-phase protected execution and single-owner fencing
Protected side effects SHALL use one-time authorization bound to the operation fingerprint and owner generation. The protected executor SHALL re-verify revision, ownership, required producer frontiers and the exact operation immediately before commit, using expected-SHA/atomic ref transitions where supported. If DSH cannot safely defer or carry out the protected action, the original request SHALL be refused immediately for a prepared retry.

#### Scenario: Protected inputs change after preparation
- **WHEN** a branch head, review evidence, ownership or required producer frontier changes after an ALLOW decision is prepared
- **THEN** the protected executor detects the mismatch before commit, executes no side effect, invalidates the authorization, and the operation requires a new prepared request

#### Scenario: Two processes contend for one store
- **WHEN** two DSH processes use the same store and the runtime owner lease changes epoch or one process pauses and resumes
- **THEN** only the current lease/epoch owner may commit, stale-epoch writes are fenced, and a missing producer frontier prevents dependent protected authorization until reconciled

#### Scenario: DSH cannot delay a protected action
- **WHEN** the host cannot hand the protected mutation to the guarded executor or defer it safely
- **THEN** the immediate response is a refusal requiring a prepared retry, never a blind allow based on a cached decision

### Requirement: Asynchronous incremental review preparation
The workflows mutation tools SHALL return an immediate submitted receipt with requestId, without awaiting durable admission, snapshot/digest preparation, evidence or reviewer activation. The runtime SHALL idempotently persist requests, publish accepted with runId and phase, and prepare inputs asynchronously using incremental digests, immutable keyed snapshots, writable reviewer copies and single-flight reuse. Cancelled requests MUST NOT activate late reviewers.

#### Scenario: Start on a large dirty workspace
- **WHEN** a user starts a review in a workspace with thousands of dirty/untracked files and no prepared snapshot
- **THEN** the tool returns a submitted receipt within budget, the runtime later reports accepted/durable with runId and preparing-inputs, the session remains usable, and the reviewer is activated later when inputs are ready

#### Scenario: Duplicate start while preparing
- **WHEN** a second identical review start arrives while the first run is preparing or live
- **THEN** idempotent retry returns the existing request or run and creates neither a second snapshot nor a second reviewer

#### Scenario: Snapshot preparation is slow or fails
- **WHEN** Git or snapshot preparation is delayed, errors, or falls back to live inputs
- **THEN** no ordinary tool or turn-close handler waits for it; the run records the failure/fallback phase asynchronously and any dependent close gate uses the prepared pending/failed obligation rather than blocking

#### Scenario: Inputs change during preparation
- **WHEN** workspace files, plan revision or heads change while a snapshot is being prepared
- **THEN** the runtime detects the generation/digest mismatch, does not publish the stale snapshot as current, and retries for the new generation

#### Scenario: Cancelled request finishes preparation late
- **WHEN** a request is cancelled during submitting, preparing or activation and its preparation later finishes
- **THEN** no reviewer is activated and the cancelled request/run cannot authorize or mutate workflow state

### Requirement: Single-flight history, recovery, adoption, and safe retention
Each workspace SHALL keep one verified history and projection per store revision, shared by recovery, adoption, prompt refresh, gates, and retention. Concurrent consumers SHALL share one single-flight load outside handlers with bounded parallelism. A full scan MUST NOT repeat per session or event, and retention SHALL remove a run only after proving the current listing revision and re-proving the terminal run under its lock.

#### Scenario: Sixteen sessions start cold
- **WHEN** sixteen sessions start simultaneously on a 2,149-run cold store
- **THEN** all handlers return immediately, the worker performs one coalesced authenticated history load, and each session receives projections from that load without per-session full scans

#### Scenario: Run changes during retention
- **WHEN** a terminal run is replaced or resumed between the retention listing and deletion
- **THEN** retention detects the revision or locked re-read mismatch, skips deletion, and preserves the live run

### Requirement: Durable owner-intake retry and dependency poisoning
Owner-intake observations SHALL be processed and persisted by the runtime; a lock timeout, storage error, or temporary unavailability SHALL poison only the affected observation identity and its dependent protected actions. The runtime SHALL retry failed observations in the background across turns until a successful attempt, without requiring a host restart, and SHALL clear the poison for that identity only after success.

#### Scenario: Lock timeout on owner message
- **WHEN** the execution-state lock is held beyond the short observation budget while an owner message is received
- **THEN** pre-step returns promptly, the event identity is marked retryable/poisoned in the runtime, dependent archive/merge/goal actions fail closed immediately, and a later successful background retry clears the refusal

#### Scenario: Another event succeeds
- **WHEN** event B of the same session succeeds while event A remains poisoned
- **THEN** event A stays failed/poisoned and its dependent protected actions remain refused until A itself succeeds

### Requirement: Gate semantics preserved off the handler path
The runtime SHALL preserve existing workflow rules asynchronously: verify reopening, retro checkpoint freshness and turnBlocks/VIOLATION accounting, review coverage and digest freshness, archive and merge authorization, goal completion coverage, due units, adoption ownership/autostart/archive rules, and dispatch bounds. A rule MUST NOT be skipped because a projection is behind; protected decisions fail closed, close decisions steer or refuse immediately, and deferred work retries.

#### Scenario: Verify reopened after later write
- **WHEN** a successful verify run exists for a turn and a later implementation write or proven shell edit occurs
- **THEN** the prepared state marks the verification stale immediately and the next close requires re-verification without waiting in the handler for Git

#### Scenario: Retro block budget
- **WHEN** a completed retro run is followed by more stale-checkpoint closes
- **THEN** the runtime preserves `turnBlocks` and the terminal `VIOLATION` accounting and the prepared close decision reflects the remaining budget without rewriting or blocking inside the handler

#### Scenario: Worker unavailable during protected action
- **WHEN** the worker is stopped or behind while an archive, merge, or goal completion is attempted
- **THEN** the action is denied immediately with a retryable reason and no PASS, authorization, or protected mutation is fabricated from stale state

### Requirement: Engine execution latency budgets
Workflows engine phases SHALL meet measured budgets including queue, retries and re-preparation: admission p95 at most 100 ms; warm inputs p95 at most 50 ms and incremental snapshot p95 at most 500 ms; cold snapshot p95 at most 5 s and p99 at most 10 s; activation p95 at most 500 ms; evidence→gate p95 at most 50 ms; gate→next step p95 at most 100 ms; warm engine overhead p95 at most 1.5 s and p99 at most 4 s.

#### Scenario: Warm review starts within engine budget
- **WHEN** a review trigger fires with a current worktree index and reusable snapshot
- **THEN** admission, input preparation, activation, evidence publication and gate readiness stay within their phase budgets and the measured warm overhead stays within 1.5 s p95

#### Scenario: Cold incident-shaped preparation
- **WHEN** no snapshot cache exists for a workspace with 5,901 dirty/untracked files and 62.8 MB of inputs
- **THEN** full snapshot preparation completes within 5 s p95 and 10 s p99 in the reference benchmark, while a one-file snapshot with a large dirty worktree does not repeat full scans

### Requirement: End-to-end workflow execution latency
On a fixed benchmark workload with the selected model, workflows SHALL meet trigger-to-actionable-result budgets including provider queue and recovery: task review p95 45 s/p99 90 s; lane/section/spec 90/180 s; integration 180/360 s; verify (no external tests) 15/30 s; retro 45/90 s; intent→action 300 ms/1 s; due→admission 250 ms/1 s; retry after release 500 ms/2 s; recovery 2/5 s. Provider time remains user-visible and is reported separately.

#### Scenario: Full task-review budget
- **WHEN** an agent completes a task and the runtime prepares, activates and publishes a task review through actionable gate result on the fixed benchmark workload
- **THEN** the measured trigger-to-actionable-result interval meets the 45 s p95/90 s p99 budget across the run sample

#### Scenario: Slow provider is visible
- **WHEN** provider queueing or generation time pushes a run past its SLO
- **THEN** the report attributes the excess to provider time while still counting the full user-visible trigger-to-actionable-result interval and any Workflows retry/recovery time

### Requirement: Critical-path minimization
Independent preparation operations SHALL execute concurrently as a dependency graph; sequential waiting is permitted only for real data dependencies. All due review lanes SHALL start simultaneously under existing admission rules, shared disk work SHALL be deduplicated, and work blocking close, integration or the next actionable step SHALL receive priority and automatic boosts when a dependent item waits.

#### Scenario: Independent preparation overlaps
- **WHEN** a review requires history/recovery, Git/digest, evidence/context lookup and context preparation
- **THEN** independent steps run in parallel and the reviewer is activated as soon as all real dependencies are ready

#### Scenario: Integration review waits on a lane
- **WHEN** an integration review cannot proceed until a specific task/lane review completes
- **THEN** that blocking task/lane review receives priority over non-blocking background work

### Requirement: Incremental input preparation
Input preparation SHALL use one incremental per-worktree index/digest and content-addressed snapshots. Only changed or new entries are rehashed; tracked unchanged inputs use Git identity; watcher signals invalidate but never prove unchanged; canonical digest and mandatory inputs remain complete. Full reconciliation SHALL run only in the background and never per review or handler.

#### Scenario: One changed file
- **WHEN** a review runs after one file changed in a large clean/dirty workspace
- **THEN** only that file's content is rehashed and the shared index produces the canonical digest without a full worktree read

### Requirement: Shared computation and deduplication
Identical digest, history, verification, snapshot and context computations SHALL be single-flight and reusable by all eligible consumers. Multiple reviews of one change SHALL share a base snapshot/preparation when scopes align, while each review retains its own mandatory-input and freshness verification. Duplicate triggers and obsolete preparations SHALL be suppressed or cancelled.

#### Scenario: Five simultaneous reviews
- **WHEN** five eligible reviews of one change start together
- **THEN** shared preparation runs once, each review validates its own inputs/freshness, and no competing copies of identical work run

### Requirement: Predictive preparation without early authorization
The runtime MAY prewarm worktree indexes, digests, context and review inputs before a trigger fires, for example as a task approaches completion. Predictive work SHALL NOT grant PASS, authorization, admission or mark evidence current; every consumer SHALL verify captured generation, freshness and mandatory inputs before publish/activation, and obsolete prewarm SHALL be discarded.

#### Scenario: Prewarm becomes stale
- **WHEN** the agent edits more files after review inputs were prewarmed
- **THEN** the stale prewarm is discarded or recomputed, no PASS or authorization is issued, and the real trigger verifies fresh inputs

### Requirement: Reviewer execution efficiency
Reviewer execution SHALL minimize model work without weakening quality: provide minimal sufficient diff/context/evidence, reuse prepared context, use provider prompt caching where supported, measure model queue/TTFT/tokens/tool calls, and batch or suppress duplicate review triggers with one review per existing section. A faster model or shorter context SHALL be adopted only after demonstrating equivalent P0/PASS review quality.

#### Scenario: Faster model candidate
- **WHEN** a faster model or reduced context is proposed
- **THEN** it is enabled only after the fixed review-quality suite demonstrates equivalent P0/PASS/repair/re-review outcomes, with latency/tokens reported alongside

### Requirement: End-to-end performance regression gate
An isolated reproducible benchmark SHALL replay the incident-shaped workload (5,901 files/62.8 MB, one-file snapshot with large dirty tree, 2,149/10,000 runs, held locks, multiple sessions/processes, cold/warm snapshots, retries/recovery) and fail acceptance on any SLO regression, missing/duplicate trigger, partial snapshot, lost evidence or weakened review. Release validation MUST NOT skip it.

#### Scenario: Performance regression blocks release
- **WHEN** a candidate increases warm inputs, activation, evidence-to-gate or trigger-to-actionable-result beyond its budget on the benchmark
- **THEN** the regression gate fails, reports phase distributions, trigger-to-actionable-result, SDLC blocked time, cache/single-flight hits and retry/recovery time, and blocks the release until fixed
