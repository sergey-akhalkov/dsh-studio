# Design

## Context

See `proposal.md` for motivation and `specs/workflows/spec.md` for required behavior. Current 7.8.1 has the correct invariant in `docs/workflows.md:733` but still violates it in several handlers: `agent/pre-step` (intent/tick branches), `tools/pre-execute` (intent/intake/archive/merge/update_goal), `tools/execute` (managed merge and Change Lead/lane guards), and `agent/turn-stopping` (record queue, history, admission, due dispatch, review activation). The live incident adds a second class: `workflows start` awaits `advanceRun` → `prepareInputs` → `worktreeDigest` (`git status --porcelain -z --untracked-files=all` plus file reads) and `createReviewSnapshot` (`cp`/freeze). Two real starts waited 9–10 minutes between `admittedAt` and `snapshotPreparedAt`: one with a 5,901-file/62.8 MB snapshot, another with a one-file snapshot where `worktreeDigest` dominated. One snapshot copy alone cannot explain the one-file case; queueing, Git, status walk, hashing, locks and contention must all be measured and removed from the call path.

The repository stores signed runs as JSON, signed `runs.verified.json` snapshots, journals and rule logic inside `packages/plugin-workflows/src/host`. We keep those artifacts and evolve them behind a runtime boundary rather than replacing storage or requiring a new DSH API. The existing `improve-session-responsiveness` change covers broader DSH/UI responsiveness benchmarks; this change owns the Workflows execution architecture and references that work instead of duplicating UI/DSH tasks.

## Goals / Non-Goals

**Goals:**
- Enforce the zero-latency handler invariant mechanically and by test: handlers perform only bounded, synchronous, in-memory work within published budgets.
- Preserve every workflow rule and trigger while moving all unbounded work (recovery, history, indexes, due/seed, evidence parsing, Git/digests/snapshots, reviewer preparation/activation, persistence, retention) to the background runtime.
- Make protected operations safe without waiting: exact revision/frontier/operation-bound prepared authority and one-time guarded execution, or immediate structured PENDING/DENY.
- Eliminate repeated full scans and repeated snapshot/digest work through single-flight, incremental indexes, content-addressed caches and review-input reuse.
- Make owner-intake observations durable and retryable across turns/restarts with per-event poisoning, plus durable journal/replay semantics for all mandatory events.
- Provide explicit submitted → accepted → preparing → ready/running/cancelled/failed status so immediate acceptance is never confused with durable admission or reviewer activation.
- Make actual workflow runs fast: meet trigger-to-actionable-result and SDLC blocked-time SLOs through incremental preparation, conservative predictive prewarm, parallel dependency graph, critical-path priority, shared computation, review batching and efficient reviewer context, without weakening any review/gate rule.
- Keep existing JSON/HMAC runs, snapshots, PASS/review semantics and workflow rules compatible; use `node:worker_threads`/existing standard libraries only.

**Non-Goals:**
- Replacing the JSON/HMAC store with a database, adding a daemon/network service or adding a runtime dependency.
- Reimplementing DSH's agent loop or requiring DSH source changes; integration hooks are isolated and verified as stage-1 tasks with documented fallbacks.
- Weakening review quality, skipping triggers/evidence, or changing PASS/P0/repair/re-review semantics to gain speed; provider/model inherent latency remains visible and is measured separately, while reviewer context/queue/tool work is in scope for efficiency.
- Enforcing workflow rules through Workflows' own live gates while developing Workflows; testing uses an isolated profile with the live plugin off.

## Decisions

### D1. Background runtime topology: coordinator, bounded heavy pool, host adapter

Run `node:worker_threads` in the plugin host: one lightweight coordinator worker owns normalized runtime state per workspace, and a small bounded pool of heavy workers (initial limit 2) performs CPU-heavy hashing/parsing/signature verification and other blocking computation. Git and other external commands are asynchronous child processes; filesystem work stays asynchronous and bounded. This avoids blocking the coordinator's ordered event loop and avoids competing with DSH's main event loop.

The coordinator owns definitions catalog, verified run index, due/trigger state, review/unit index, digest/snapshot manifests, recovery/adoption queues, durable inbox/outbox, leases and indexes. The host main thread keeps only compact immutable projections and synchronous intake state. The host adapter queues worker commands (start/cancel reviewer, deliver prepared steer/actions, storage/git jobs where appropriate) on a separate background dispatcher, never inside event handlers. Worker messages carry workspace/session/turn/generation/epoch/sequence; the host rechecks stop/generation and ignores stale actions.

Why not `void async` in the main loop: JSON/HMAC verification, full-directory walks, plan parsing and rule evaluation still consume the shared event loop. Why not a separate process/database: worker threads need no service lifecycle and the existing signed file store remains the durable source. Why not SQLite initially: it would force a storage/downgrade migration and duplicate existing signature/adoption rules; indexes and runtime files are rebuildable. A storage swap later is independent if the projection boundary is kept.

### D2. Event protocol and durable journal: synchronous intake, ordered watermarks

Every handler transition calls `rt.events.submit(event)` synchronously. It validates the bounded shape, updates host state (`turnState`, counters, pending writes/checks, invalidation fences), assigns/keeps identity and enqueues a compact immutable event. It never awaits disk or a worker round-trip.

Envelope:

```text
{
  v, eventId, producerId, producerEpoch, sequence,
  workspaceId, sessionId?, turnId?, stepId?, kind, observedAt,
  payload: compact bounded facts (target <= 4 KiB or stable reference)
}
```

Each producer has an epoch and monotonic sequence; retries preserve `eventId`. Per-area ordering is `(workspaceId/scope, session)`; independent repositories/sessions do not need a global order. `payload` carries routing/evidence metadata only: tool name/callId/isError/write paths/command text/exit code, never full tool output/transcript/run store/arbitrary large arguments. Large inputs use stable references to existing sources; mandatory content is never silently truncated.

Lifecycle per area: `observed → submitted → persisted → applied → effects-scheduled → settled`, with separate published marks `observedSequence`, `persistedSequence`, `appliedSequence`, `settledSequence`. A required event before the watermark (gap or unfinished effect) prevents masking by later events and keeps dependent protected authority unavailable; independent actions in other sessions continue. Duplicate/reordered delivery is idempotent by `(eventId)`/`(scope,session,sequence)` and rule/dedupe identity.

Durability: the worker appends accepted events to HMAC-protected journal segments (batching small writes in the background) under `.dsh/workflows/runtime/{inbox,journal,checkpoints,outbox}`. `accepted` is issued only after segment persistence/checkpoint; a host receipt before that is explicitly `submitted`/`durable:false`. Startup validates segment integrity, loads the checkpoint and replays unfinished events. Crash before worker persistence is covered by replay/reconciliation from DSH's durable session event log/session store (host adapter cursor per session) for session/tool/owner events, and by workspace fingerprint/change/due rescan for engine-only filesystem events. If a producer's state cannot be confirmed after a crash, the scope stays unresolved and dependent protected operations stay refused until reconciliation proves their fate; no fabricated durability is reported.

Intake is bounded by event count and bytes. Repeating invalidations/non-mandatory signals may coalesce; owner/intent/record/review results coalesce only with proven equivalence. On mandatory-event reserve exhaustion, invalidate protected decisions, mark the scope for reconciliation, return immediate retryable refusal for new explicit requests and keep ordinary tools working; never grow memory without bound. Stop/cancel updates `turnState.stopped` synchronously and fences the generation; late worker results or late preparation cannot commit or activate for a stopped generation.

### D3. Prepared state, indexes, decisions and leases

The coordinator publishes delta projections from worker indexes to host maps: compiled definitions/triggers, run summaries by id/session/change/trigger, active/due rows, review/unit/evidence summaries, turn summary, prepared decisions, owner poison/unresolved state and lease state. No full run array is copied to the host after each write; host memory is bounded.

Every projection/decision carries explicit boundaries: `evaluatedThrough` per session, `workspaceGeneration`, `runtimeEpoch`, `definitionsRevision`, `storeRevision`, `changeRevision`, `ownerFrontier`, `evidenceRevision`, `operationFingerprint`, `expiresAt`. Decisions have `verdict: ALLOW | DENY | PENDING`, a reason, and for protected actions a one-time authorization bound to operation fingerprint and owner generation. Host checks are a bounded number of in-memory comparisons; missing/stale/contradictory/hash-invalid state is never ALLOW.

Host invalidations happen synchronously on write/check/stop/new owner event/revision mismatch/catalog reload; affected decisions become not-ready. Worker recomputes only affected indexed scopes after each accepted event, never full-store scans per event. Compiled definitions are loaded in the background; a failed load is distinct from a successfully empty catalog, and until a load is proven ready protected tools fail closed with immediate retryable refusal (no 200 ms handler wait, no treating missing as empty).

### D4. Handler contracts (what remains on the main thread)

| Handler | Allowed synchronous work | Never does |
|---|---|---|
| `agent/pre-step` | validate stop/generation; update bounded turn/step/tick state; match prepared early-lane decision; submit compact owner/turn observation; return `next()` | await definitions, owner-intake/execution persistence, Git fingerprint, recovery, history, admission, adoption, milestone/phase journal I/O |
| `tools/pre-execute` | compact command classification; compiled trigger match; prepared protection/lease check; submit tool-start fact; return `next()` or immediate PENDING/DENY | ensureAuth/recover/seed/history/admission/awaitObservations/archive authorization/merge decision/Git/registry reads |
| `tools/execute` | prepared Change Lead/merge lease check; return `next()` for ordinary commands; deny immediately if protected authority unproven; hand protected action to guarded executor | Git resolves/merge, lane-root registry I/O, execution-state I/O |
| `tools/result` | bounded routing metadata extraction; update write/check/tick counters; invalidate decisions; submit result fact; return | full JSON serialization/copy of output, plan parsing, evidence checks, persistence |
| `agent/turn-stopping` | read current prepared close decision; check turn/generation/stop; return prepared steer/allow or immediate safe PENDING/refusal; submit close fact | queued-record wait, auth, history, due load, admission, dispatch, reviewer start, plan/evidence reads, refreshPrompt |
| file/subagent/other events | bounded path/identity classification and event submit | directory reads, digesting, trigger seeding, persistence |

Handlers never await phase/journal writes; `flushStepPhases` becomes a nonblocking submit. All Workflows heavy modules are outside the host-handler import graph, enforced by an import-boundary test.

### D5. Gate preparation, stale policy and two-phase protected execution

The coordinator increments/prepares decisions for verify, retro, checkpoint, review coverage/digest freshness, due, lane/progress, archive/merge/goal and intent as events arrive, using indexes. `turn-stopping` is a lookup, never an evaluator. All rules keep existing semantics: verify reopening on later writes/proven shell edits; retro checkpoint freshness and `turnBlocks`/`VIOLATION`; P0/PASS review thresholds and coverage/freshness; repair/re-review limits; archive authorization; `workflowsMergeGate.authorize({workspace,change,branch,base})` for the exact pair; goal completion coverage/ownership; adoption ownership/autostart/archived-change; due dispatch bounds; intent definitions load/trigger dedupe.

Policy matrix:

| Operation | Current prepared decision | Not-ready / stale / worker behind / degraded |
|---|---|---|
| ordinary tools, observations, prompt/status | use last verified projection; refresh in background | proceed immediately; mark stale/reconcile |
| turn-stopping required gates | return prepared allow/steer directly | immediate safe steer/PENDING/refusal ("workflows state is being prepared; retry") or documented internal-error fail-open only for non-security operational gates, while queueing obligations; never wait |
| archive, managed merge, update_goal, workflows mutations | allow only with exact matching prepared decision + one-time authorization/lease | immediate structured PENDING/DENY with reason; no mutation |
| owner-intake-dependent operations | use prepared intake state | keep only affected event/scope poisoned; refuse dependents; retry in background |
| review dispatch/start | reuse prepared request/run state or queue job | immediate submitted/pending result; no handler wait |

Protected side effects use two-phase execution. Phase 1: host checks prepared decision and submits request to the guarded executor; it returns PENDING/queued without waiting. Phase 2: executor, before commit, re-verifies revision, ownership, required producer frontiers, exact operation/inputs/expected heads and one-time authorization under the relevant cross-process lock; Git refs use expected-SHA/atomic transitions where available; otherwise serialization/recheck under lock. Authorization is one-time and invalidated by any relevant write/stop/ownership change. If DSH cannot defer a protected action or pass it safely to the executor, the original request is refused immediately for a prepared retry; a cached decision is never a blind allow for an ordinary tool. Archive authorization never grants merge permission.

Verify Git baseline stays conservative: background pending/tainted/untrusted baseline publishes `implementationChanged=true` without making the handler wait. Turn-stopping at an unresolved authority immediately applies existing hold/steer policy, registers one preparation request per generation (no infinite steering messages), and user Stop retains priority.

### D6. `workflows` mutation tools and asynchronous incremental review preparation

**Result contract change (BREAKING for result consumers):** `workflows start/resume/cancel` validate compact arguments and return immediately:

```json
{ "ok": true, "requestId": "req_...", "status": "submitted", "durable": false, "phase": "queued" }
```

The runtime later publishes `accepted`/`durable:true` with `runId` and explicit phase (`accepted`, `admitted`, `preparing-inputs`, `snapshot-ready`, `activating`, `running`, `completed`/`failed`/`cancelled`). Request identity/idempotency keys make retries return the existing request or linked run; intentionally independent starts keep distinct request identities. Cancellation is allowed at every phase; a cancelled request can never activate a reviewer after late preparation. Admission errors and preparation/activation results are delivered through the existing Workflows representation and completion events; success of submission does not claim reviewer activation. Input schema stays compatible; callers/UI/tests/docs handling mutation results adapt.

Review preparation:

1. **Per-worktree incremental index** in coordinator/worker: repository/worktree identity, HEAD/index revision, generation, tracked entries, dirty/untracked entries, content digests, completeness. Initial walk runs once in the background; subsequent updates come from known tool writes, filesystem notifications (invalidation signal only, not proof of absence), Git ref/index changes, periodic background reconciliation and explicit invalidation after uncertain commands. Full `git status --porcelain=v1 -z --untracked-files=all` remains a background reconciliation, never per review/handler. Size/mtime only optimize re-reads, never prove content unchanged; mode/type/symlink/rename/staged-unstaged/change-specific inputs are included. Canonical digest format stays compatible; if full-record pass is required it runs over the prepared index in a worker.
2. **Immutable snapshot manifest/cache**: snapshot key = H(repositoryIdentity, worktreeIdentity, reviewScope, headOid, verifiedInputsDigest, changeDigest, snapshotFormatVersion). Publish immutable snapshots only after verifying captured inputs against current generation and evidence; a changed input makes the snapshot stale/non-current and retries for the new generation. Reuse snapshots on exact key + manifest integrity; a mutable reviewer checkout gets its own working directory and never shares writable hardlinks. `cp(change.dir,...)` becomes manifest-based copying preserving all mandatory inputs; exclusions require proof of current review-rule equivalence. Worktree files may use Git object store/hardlinks/reflinks where safe for immutable inputs; dirty/untracked files are copied/frozen.
3. **Single-flight** per snapshot key and shared index/digest key: task/spec review consumers join shared preparation; cancelling one consumer does not cancel others; after last consumer cancels, unneeded work stops and snapshots/leases are reclaimed.
4. `advanceRun`, `prepareInputs`, snapshot/digest/evidence preparation and reviewer activation run only in worker/background adapter jobs. Progress phases include queue wait, Git, manifest, copy, verify, activation so the observed 555–592 s interval is attributable.

A snapshot can still take time in the background; handlers and `workflows` mutations never wait for it.

### D7. Single-flight history, recovery, adoption and safe retention

Coordinator owns a workspace state machine `cold → loading → recovering → ready|degraded`, with one verified history/projection per `(workspace,store revision)`. Recovery, adoption, prompt refresh, seed trigger identities, due, gates and retention share it. Full file verification runs only in background with bounded global parallel I/O; HMAC/parsing run in heavy workers. `runs.verified.json` remains signed cross-process snapshot; owned writes update indexes incrementally and do not trigger another full listing.

Single-flight keys: definitions by workspace+definitions revision; history by store+listing revision; full HMAC verification by store+revision; recovery by scope+runtime epoch; trigger identities by scope+definitions+history revision; due by scope+state revision; Git fingerprint by worktree+generation; snapshot by snapshot key; retention by store+retention revision. Cold start loads a trusted checkpoint, replays journal, validates revision, verifies changed runs, recovers active executions and publishes decisions; ordinary tools work throughout, protected decisions remain unavailable until proof completes. Indices/caches are rebuildable; damaged journal/signatures keep affected authority unresolved, never re-signed as trusted.

Retention keeps the fast path (no reads if under budget and nothing expired), runs in a single background job per store, builds the deletion plan outside the lock, rechecks listing revision, protects active runs/required evidence and deletes in small background batches only after locked re-proof of terminal state. Recovery/adoption select from indexes and never duplicate a reviewer; owner/intake retry is independent of the next DSH event.

### D8. Owner-intake durability and retry

Replace `recordOwnerEvent` retryable ignored with a durable pending state in runtime: `pending → applying → applied`, with `retry` (lock/temporary error, exponential backoff + jitter) and `unresolved` (invalid evidence). Idempotent redelivery; success clears only its eventId; failure survives restart; a long lock never holds a handler; unresolved owner event blocks only related protected decisions. `awaitObservations` disappears from handlers. Runtime persists retry metadata in the durable journal/checkpoint/outbox and publishes poison/unresolved state in host projection; archive/merge/update_goal/close checks read that projection immediately. Another event's success never clears a poisoned eventId.

### D9. Multiple processes, leases, epochs and fencing

One runtime owner per shared store holds a time-bounded cross-process lease with monotonic `epoch`, `ownerId`, `expiresAt`, `storeRevision`. Other processes enqueue events through their own durable inbox and consume signed projections. Each ownership acquisition increments epoch; before authoritative mutation the owner verifies lease, epoch, expected revision and resource ownership under the existing cross-process lock; lease expiry alone is not mutual exclusion and stale-epoch writes are fenced. Workspace/worktree state is separate by identity; shared-store coordination uses repository/store identity.

Before protected authorization, the runtime establishes the required producer frontier for all active producers relevant to the operation; required events before it must be durably persisted/applied. Concurrent relevant changes serialize with the operation or invalidate authorization; an unreachable producer with unconfirmed state blocks dependent protected authorization until recovery. A second session observing a write cannot be ignored by a first session's stale merge decision. Cross-process locks/timeouts (current 5s manager timeout) are internal worker concerns only; encountering a busy lock frees execution capacity and schedules retry while coordinator serves other areas. No DSH handler calls `mutateLocked`/`runScope`.

### D10. Scheduler, backpressure and observability

Coordinator scheduling priorities: P0 required-event persistence/invalidation/lease management; P1 gate decisions/required records/cancel/ownership recovery; P2 admission/due/reviewer activation/publication; P3 snapshot/digest/incremental history; P4 full reconciliation/cache warm/retention. Initial limits: one coordinator per process, at most two heavy computation workers, one full Git walk per worktree and one full verification per store revision, global bounded filesystem-op budget sharing the existing stat concurrency 16, dedicated queue for mandatory events and fairness across workspaces/sessions. Long work is chunked so urgent events are served between slices. Existing simultaneous due-lane dispatch rules are preserved; scheduling limits bound shared I/O/CPU during preparation.

Metrics: host `handler.duration_ms`, `handler.sync_duration_ms`, `handler.budget_exceeded`, `tool.workflows_overhead_ms`, `event_loop.delay_ms`, `event_intake.queue_depth/overflow`, `gate.lookup_ms`, `gate.pending_count`; runtime `event.persist/apply_latency_ms`, `event.oldest_pending_ms`, `owner_event.retry/unresolved_count`, `history.load/verify/singleflight_join_count`, `git.status/digest/files_scanned/bytes_hashed`, `snapshot.queue_wait/manifest/copy/verify/cache_hit_ratio`, `run.request_to_admission/admission_to_inputs/inputs_to_activation_ms`, `lease.wait/takeover_count`, `scheduler.queue_wait_ms`. For each snapshot record queue, lock, Git, manifest, copy, hash and verify separately to attribute the observed 9–10 minutes. UI shows phase, elapsed, waiting reason and cancellation availability.

Budgets for Workflows' own work excluding `next()`/requested tool execution (reference machine): pre-step/ordinary tools p95 ≤2 ms, max ≤10 ms; turn-stopping p95 ≤5 ms, max ≤15 ms; protected lookup p95 ≤2 ms, max ≤10 ms; mutation receipt p95 ≤2 ms, p99 ≤5 ms, max ≤20 ms; workflow status read p95 ≤1 ms, p99 ≤3 ms, max ≤15 ms. Event-loop lag/GC measured separately with full call time. Any repeatable ceiling breach blocks acceptance; seconds by Workflows are P0.

### D11. Storage compatibility, module boundaries and rollout

Keep `.dsh/workflows/runs/*.json`, HMAC, `runs.verified.json`, review evidence/PASS formats, revision checks, admission/retention/recovery policies and published run compatibility. Add `.dsh/workflows/runtime/{inbox,journal,checkpoints,leases,outbox,indexes,snapshots}`; JSON runs remain authoritative for existing runs, durable journal is authoritative for unfinished new events, indices/caches rebuildable. Losing journal with unfinished mandatory events requires reconciliation and forbids automatic related authorization. Damaged signatures are never re-signed as trusted. Rollback keeps JSON/HMAC compatibility; normal downgrade first completes/records unfinished requests and hands over confirmed state; old versions cannot read new journal, so downgrade with unfinished mandatory events requires controlled recovery.

Target module layout (existing proven `runs.ts`, `git.ts`, `review-snapshot.ts`, `execution/manager.ts` logic moves behind runtime/storage/review modules):
```text
host/{handlers,event-intake,read-model,prepared-decisions,runtime-bridge}.ts
runtime/{worker,coordinator,scheduler,journal,reducer,recovery,leases,outbox}.ts
execution/{manager,triggers,admission,gate-engine,effects}.ts
storage/{runs-index,retention}.ts
review/{worktree-index,snapshot-cache,preparation}.ts
```
Current points to replace: `index.ts:2788` definitions loader (background states ready/empty/failed/loading); `:4102` awaitObservations (event watermark readiness); `:4115` awaitBriefly removed from handlers; `:4131–4162` owner poison → durable sync; `:6244` pre-step; `:10512` prepareInputs → scheduler; `:12705/:13829` pre-execute unified bounded handler; `:13606/:13750` execute guarded handoff; `:14191` turn-stopping lookup; `:17208` await advanceRun → submit RunRequested; `runs.ts:1098` background single-flight revision; `runs.ts:1364` independent retention; `execution/manager.ts:141` locks only outside host.

Migration stages with shadow mode (no duplicate reviewers/evidence/authority during shadow):
1. Contracts, metrics, harness, failing reproduction and import-boundary tests; no behavior cutover.
2. Runtime foundation: coordinator/worker/heavy pool, durable journal/outbox/checkpoints, projections, single-flight history/recovery/due/indexes; shadow evaluation compares legacy vs runtime decisions/triggers without side effects.
3. Ownership by whole scope: read-only handlers/gates consume prepared projections; move verify/retro/review/due/close decisions; move review preparation (index/digest/snapshot/reviewer activation); benchmark incident scenarios.
4. Protected execution/durability: two-phase protected executor, leases/epochs/fencing/multi-process frontiers, owner-intake durable retry, mutation submitted/accepted results and UI/callers adaptation.
5. Zero-latency cutover and cleanup: remove legacy synchronous/await paths and feature flag, run full acceptance matrix/load/fault/multi-process/crash tests, update docs/specs, release with live Workflows off independently reviewed. Rollback by feature flag to previous handler path; runtime journal unfinished obligations must be reconciled as above before downgrade.

### D12. Low-latency execution engine (equal completion criterion with zero-latency handlers)

Backgrounding removes harm to DSH but does not improve SDLC speed if a run still takes 9–10 minutes. Measure `trigger-to-actionable-result` (obligation arises → actionable gate/next-step result, including queue, retries, recovery and re-preparation) and `SDLC blocked time` (when the main agent cannot proceed because of Workflows). Targets on the reference benchmark: admission p95≤100 ms; cache-hit inputs p95≤50 ms; incremental snapshot p95≤500 ms; cold incident-shaped snapshot p95≤5 s/p99≤10 s; activation p95≤500 ms; evidence→gate p95≤50 ms; gate→next step p95≤100 ms; warm engine overhead p95≤1.5 s/p99≤4 s. Full-run targets: task review p95 45 s/p99 90 s; lane/section/spec review 90/180 s; integration 180/360 s; verify without external tests 15/30 s; retro 45/90 s; intent→action 300 ms/1 s; due→admission 250 ms/1 s; retry after resource release 500 ms/2 s; active-run recovery 2/5 s. Provider queue/TTFT/tokens are reported separately but remain in user-visible time. Fixed benchmark + chosen model define the measurement; a faster model is adopted only after equivalent P0/PASS/repair/re-review quality is proven.

Execution mechanisms:

- **Incremental Git/snapshot engine:** one per-worktree index/digest; rehash only changed/new inputs; Git identity for unchanged tracked inputs; immutable content-addressed snapshots with manifests; shared base/preparation across reviews with per-review freshness; copy only differences and freeze mandatory inputs; never repeated full `git status`/dirty walks per review.
- **Dependency-graph parallelism:** run independent history/recovery, Git/digest, evidence lookup and context preparation concurrently; sequential only for real dependencies; all due lanes start simultaneously under existing rules; deduplicate shared disk work.
- **Conservative predictive preparation:** as the agent edits and approaches task completion, prewarm index/digest/context/review inputs so confirmation near task tick is fast. Prewarm never grants PASS/authorization/admission or marks evidence current; consumer verifies captured generation/inputs; obsolete prewarm is cancelled/discarded; prewarm uses low/bounded priority unless promoted.
- **Critical-path priority:** dependency-aware priority (P1/P2) boosts work blocking close/integration/next step; integration review prepares as final lanes finish; stale preparation is cancelled; duplicate triggers/reviews suppressed (one review per existing section, compatible preparation shared).
- **Reviewer efficiency:** provide minimal sufficient diff/context/evidence, reuse prepared context and provider prompt caching, measure model queue/TTFT/token/tool-call counts, batch compatible reviews; preserve all review rules and verify quality before any model change.
- **Regression gate:** isolated reproducible incident-shaped benchmark (5,901 files/62.8 MB + one-file/large dirty tree, 2,149/10,000 runs, held locks, multi-session/process, cold/warm snapshots, retry/recovery) records phase distributions, SLOs, SDLC blocked time, cache/single-flight hits and retry/recovery; any SLO regression, missing/duplicate trigger, partial snapshot, lost evidence or weakened review blocks release; release validation cannot skip it.

Independent implementation lanes: snapshot performance (index/snapshot engine, git/review-snapshot integration), run acceleration (critical-path/dependency scheduler, preventive preparation, reviewer efficiency), performance acceptance (benchmark/metrics/SLO regression harness). Host integration and shared contracts remain one owner to avoid conflicts in the large central module.

## Stage 1 API probe evidence

Read-only probe of the installed `@deepseek-ai/dsh-session`, `dsh-agent` and `dsh-tools` declarations in the plugin dependency fixture (`packages/plugin-workflows/node_modules/@deepseek-ai`):

- `dsh-session/lib/types/index.d.ts:230-232` marks `Session.snapshotEvents()` as deprecated for new synchronous event reads; `SessionStore` exposes seeded create/restore (`index.d.ts:402-455`) but no plugin-facing durable replay cursor. Durable inbox splices are projected in `dsh-agent/lib/types/types.d.ts:44-50,97`. Therefore the runtime keeps its own durable inbox/journal/outbox and uses DSH session snapshots only through the existing bounded host seam for reconciliation; when a persisted-but-unapplied or unconfirmed scope remains after restart, protected authority stays unavailable until proven. This is the fallback selected by D2/D9.
- `dsh-agent/lib/types/runtime-types.d.ts:164-228` exposes `Agent.inbox`, cancellation, and asynchronous `steer(message)` delivery, which the host action dispatcher uses outside handlers. It exposes no API to defer an arbitrary protected tool call for background re-verification/commit before dispatch. Therefore the two-phase guarded executor applies where the host can carry the protected operation safely; otherwise the immediate prepared-retry refusal in D5 is the verified fallback, never a cached blind allow.
- DSH session-event replay is an existing host seam, not a new durable cursor for plugin-private events; startup workspace/due reconciliation and unresolved-scope fail-closed behavior cover engine-only events. Exact runtime storage remains `.dsh/workflows/runtime` additive files.

## Risks / Trade-offs

- **Asynchronous start changes contract:** mutation results become submitted/accepted; clients/UI must render request/phase and distinguish submission from durable admission and activation. Mitigation: idempotent request ids, explicit status, cancellation all phases, adapting every caller/test/docs.
- **Prepared decisions can go stale or miss external writes:** revision/frontier/operation-bound one-time authorizations, guarded executor recheck, watcher plus periodic reconciliation, fail-closed/ PENDING; never TTL alone, never cached allow for protected actions. External writer changing files between final check and arbitrary shell command remains outside plugin control; guards/leases and exact command binding minimize it and fail closed when proof unavailable.
- **Crash window between sync submit and durable persist:** submitted ≠ accepted; DSH durable replay for session/tool/owner events + startup workspace/due rescan; unresolved scope blocks protected authorization; crash injection at every boundary.
- **Fail-closed refusals during cold start/contention:** deliberate bounded refusal for protected commands; ordinary tools continue; clear retryable reason and background progress restore authority.
- **Background resource contention:** coordinator separate from heavy pool, priorities, bounded workers/I/O, chunking, fair scheduling, cache reuse; handlers never wait.
- **Complexity of cross-process fencing:** lease/epoch plus lock verification under the existing store protocol; stale epoch cannot commit; tests with 2–4 processes and paused/resumed owner. DSH replay/deferred-action hooks are verified in stage 1; fallback uses persisted outbox/session-store reconciliation and immediate refusal if protected action cannot be deferred safely.
- **Long PENDING:** observable reason/age, controlled retry, explicit unresolved state and cancellation; no unbounded polling or memory.
- **Rule drift:** shadow differential tests compare old/new decisions/triggers/obligations on identical event streams; parity required before ownership cutover.

## Verification Matrix

| Scenario | Load / held operations | Required result |
|---|---|---|
| Cold empty start | Empty store | handlers within budget |
| Large history | 1,000 / 10,000 / 100,000 runs, 52 MB events | latency independent of run count; one coalesced verification; correct state |
| Held locks | admission/run/execution/publication/journal locks for 5 s/60 s/10 min | ordinary tools/handlers within budget; protected PENDING/DENY without waiting; no corruption |
| Sessions/processes | 1/8/32 sessions, 2–4 processes | no cross-session stalls; single owner/fencing; no duplicate execution/reviewer |
| Snapshot incident | 5,901 files/62.8 MB and one-file snapshot with slow worktreeDigest | mutation returns receipt within budget; background phases attributed; no handler/tool wait |
| Slow Git/snapshot | artificial 10 min delay, concurrent lanes/spec reviews | host responsive; single-flight shared inputs; duplicate start reuses request/run |
| Definitions error | unreadable/corrupt/absent catalog | no false empty; protected commands immediate refusal; successful reload restores authority |
| Owner intake | locks, temporary errors, redelivery | no lost mandatory record; per-event poison; retry across turns/restart clears only own event |
| Runtime crash | crash at every event/prepare/activate/publish boundary | idempotent replay; submitted vs accepted truthful; stop priority; no late activation |
| Corrupt HMAC / stale gate | changed run/checkpoint, SHA changes after preparation | protected operation refused; guarded executor commits nothing |
| Inputs change during snapshot | concurrent writes/plans/heads | stale snapshot not current; retry new generation |
| Cancellation | during submit/prepare/activate | no reviewer activation or mutation after cancel |
| Long workload | multi-hour sessions/snapshots/retries | bounded queues/memory; caches released |
| Multi-session lifecycle | 16 sessions full `pre-step → pre-execute → execute → result → next pre-step → turn-stopping`, concurrent starts/archive/merge/goal | handler budgets met while worker blocked, rules eventually exactly-once, protected ops fail closed, no duplicate reviewers |
| Architecture boundary | import scan + latency spans | handlers cannot import FS/Git/admission/storage/verification; any awaited I/O/hard-ceiling breach fails CI |

## Open Questions

None blocking implementation. Exact DSH durable-replay cursor and deferred protected-action capabilities are verified in task 1.3; fallback reconciliation and immediate refusal are specified, so the design does not depend on an unverified hook.
