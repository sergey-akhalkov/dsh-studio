# Design

## Context

Issue #75 reports a root turn repeatedly receiving `workflows state is being prepared; retry close` across 15 involved changes. Cancelling review runs and releasing locks did not restore progress until the plugin reloaded. Repeated attempts created duplicate `retro` runs. Trigger-heavy observations could also exceed the session journal's 4,096-byte record limit.

The baseline is `origin/main` at 7.11.1 (rebased from 7.10.4). In `packages/plugin-workflows/src/host/index.ts`, the observation listener queues `agent.turn-stop` through `record()`. The engine listener captures the session's `recordQueues` tail, starts background evaluation and waits up to five seconds for readiness. Its wait includes a synchronous admission-lock probe. The 30-second watchdog releases preparation ownership without retaining a terminal close decision. A subsequent stop can therefore begin another expensive attempt.

DSH awaits `agent/turn-stopping` listeners sequentially. A steer starts another model step. DSH provides no separate operation to suspend close until background readiness. The handler needs an immediate decision, and unresolved preparation needs a finite outcome that survives the retry it causes.

The released `fix-workflows-prepared-guards` change remains unarchived. Its delta already modifies `Zero-latency event handlers` and `Handler latency budgets` and adds close preparation, admission and tool-result continuity requirements. This change preserves those budgets, cancellation guarantees and ordering constraints. It replaces the five-second handler wait and watchdog-only timeout behavior with immediate decision delivery and a terminal preparation warning. Its delta uses distinct requirement names for these additions. When synchronizing the stacked changes, retain the earlier lane-guard exceptions and reconcile the earlier reference to a five-second wait with this design. Leave the earlier change's artifacts untouched.

## Goals / Non-Goals

### Goals

- Return a current decision or immediate pending diagnostic within the documented handler budget of p95 ≤ 5 ms and maximum ≤ 15 ms.
- Bound background close preparation to 30 seconds, preserve meaningful event order and keep ordinary tool results moving across sessions.
- Make pending close readiness non-actionable for the model and prevent read-only or all-suppressed no-op steps from renewing the logical close.
- Prevent synthetic retries from duplicating active triggers, review work or checkpoint obligations.
- Allow a turn to finish with a visible preparation timeout warning while preserving outstanding obligations and protected-operation authority.
- Bound every session journal record to 4,096 UTF-8 bytes and expose diagnostic aggregation and loss accurately.
- Keep expensive review preparation outside workspace admission for explicit and automatic starts.

### Non-Goals

- Change review eligibility, verdicts, checkpoint evidence, verification rules, review autostart defaults or protected-operation authorization.
- Rework Change Lead, patch or lane guards, replace the background runtime, or change DSH APIs.
- Add a model-facing `close` action or redefine `workflows start` as closing; closing remains the end of the model's reply.
- Increase timeouts, alter lock reclamation policy, introduce dependencies or configuration, or migrate persisted runs.
- Backport the change to 7.10.0.

## Decisions

### D1. Give each close preparation one owner and one deadline

Manage one record in `src/host/index.ts` per normalized workspace, session, turn and session generation. Keep the revision and decision checks in `handlers/close-state.ts` and reuse `handlers/prepared-decisions.ts` for bounded in-memory lookup.

The record tracks `idle`, `preparing`, `ready`, `failed`, `cancelled` and `superseded` states, external revision, processed-event boundary, attempt ID, phase, start time, deadline, queue wait, processed and total changes, abort signal, result and termination reason. A timeout is a `failed` preparation with an explicit timeout reason and a retained terminal close result.

Start the 30-second deadline when close preparation is requested, including queue and admission waits. Repeated requests for unchanged inputs join the current attempt or consume its result. A synthetic retry never extends its deadline. Genuine invalidation supersedes obsolete work. Re-preparation within the same logical close retains the original deadline.

Check the attempt ID, revision, generation and cancellation state before publishing, committing or releasing ownership. Replace unqualified cache cleanup by key with ownership-checked cleanup. A late `finally` or watchdog cannot remove a successor. Release waiters and timers on every terminal path while retaining the current decision or termination reason for consumption.

Propagate cancellation through admission waits, worker and Git operations, `recordNow()` and `evaluateTurnCloseRules()`. Recheck after asynchronous boundaries and immediately before side effects. Stop, disposal and session replacement revoke preparation and outstanding gate messages immediately. A stopped turn cannot receive a timeout warning.

On expiry, retain the originating turn's observed applicability facts independently of the abandoned attempt and its cleanup. Turn-end persistence of unfulfilled obligations belongs to the terminal outcome described in D4. Consuming the close decision or replacing the preparation must not discard a queued historical write.

A timer that only clears a pending entry permits an indefinite succession of fresh attempts and loses the reason preparation ended.

### D2. Separate observation, preparation, application and delivery

Register each stop attempt once through the existing observation path. Give significant tool, file and session observations an ordered processing boundary. Capture the required boundary for the logical close and advance it as prior observations are applied. A gap requires reconciliation.

Move expensive condition, settlement and review preparation outside the session's serialized recording work. Wait in the background only for the captured boundary. Do not await the entire `recordQueues` tail or put a second heavy evaluation behind each stop observation.

Apply current results in a short, cancellation-aware operation. Preserve the ordering in which an actual stop can create a run that its gate must then evaluate. Publish a ready decision for the handler. Synthetic observations retain their diagnostic record without repeating active evaluation.

Use the live Host recording and background preparation paths. The current `submitRuntimeEvent()` is a placeholder, so the change cannot rely on it to establish processing order or durability.

This separation retains causal ordering for significant events while allowing ordinary `tools/result` records to reach the journal during slow review preparation.

### D3. Prepare facts early and consume decisions immediately

Schedule reusable facts after significant `agent/pre-step`, `tools/result`, workspace changes and run transitions using the existing background preparation and caches. Bind facts to the applicable store, definition, change, session and turn revisions. Predictive preparation grants no authority and creates no close-triggered run.

Keep both `agent/turn-stopping` listeners limited to bounded in-memory registration, invalidation, lookup and submission. Remove `waitForTurnClosePreparation()`, its five-second wait, the intermediate `existsSync` lock probe and readiness waiting from the handler path.

At an actual close, validate the current projection and processed boundary. Deliver a ready allow, waiting close or refusal immediately. Otherwise request the single background preparation and return the pending readiness diagnostic immediately until that preparation settles, is cancelled or reaches its deadline; each unresolved close while it remains pending returns that diagnostic so the turn stays open, and unchanged synthetic retries join the same attempt without restarting heavy preparation. No pending diagnostic is delivered after the deadline or another terminal outcome. Pending readiness is not a refusal and does not consume any refusal budget. Preserve the existing subagent exemption and Stop precedence.

The pending diagnostic is a passive notification, not a task. It MUST state that close preparation is automatic and must NOT say `retry close`, name `workflows start` as a remedy for closing, or imply that a tool call is required. It may tell the model to continue already-permitted repair work or to finish the response without another report. When findings await repair, their existing settlement guidance supplies the concrete repair action. Without a non-model turn-hold API, one short synthetic step is the only way Workflows keeps the turn open; the progress guard in D5 and D8 bounds that cost so it cannot become an endless tool loop.

Shortening the synchronous wait would still violate the handler budget. Moving expensive work into an unawaited function with a heavy synchronous prefix would have the same effect.

### D4. Limit fail-open to unresolved turn-close preparation

At the 30-second deadline, terminate unresolved preparation and retain its outcome independently of the abandoned operation. Capture the phase, elapsed duration, processed and total changes, queue wait and termination reason. Publish a bounded warning to the session journal and health surface.

The deadline MUST have one source of truth: the code constant, warning text, health details and API values render the same 30 seconds, never a `30s` label beside a `120 seconds` reason. Capture the oldest incomplete significant record ticket that holds a pending `record-wait`, including its event kind and age (and a bounded redacted identity when available), or record explicitly that no incomplete ticket is attributable. Expose the same bounded facts through the timeout health warning and API. The warning remains diagnostic: it does not tell the model to call tools or retry closing.

For a live root turn, deliver the warning once as a terminal diagnostic steer. The next unchanged synthetic close consumes the terminal outcome without another pending readiness diagnostic or another preparation. The warning explains that the turn may finish, outstanding reviews remain due and unresolved turn-bound work will remain visible. A timer must never start a new turn after Stop or after the turn has ended. After a real expiry and before the turn actually ends, a read-only or status observation in that same turn that newly makes `retro` or `verify` applicable is added to the retained expired outcome without a new preparation, deadline or warning, and is finalized once at actual turn end if still unfulfilled. A persisted historical close-preparation timeout failure is terminal: neither resume nor cancel may change its status, step, evidence or reason from its own or an idle/absent session. This is at most one model warning steer per turn: if genuine activity in the same open turn starts a new logical close that also expires, the retained journal, health and API details update to the latest phase and blocking ticket without delivering a second warning message; a new turn has its own warning allowance.

Use `reviewDeliveryFor()` in `gates.ts` for the shared per-turn refusal budget. Pending close-preparation readiness diagnostics are outside that budget and are bounded only by the single preparation attempt, its cancellation and its 30-second deadline; they never freeze timeout obligations or spend review/obligation refusal capacity. Before an actual refusal's reason is known, use the turn's existing shared cap. If none has been fixed, use the current in-memory `task-review` setting for shared delivery, falling back to 3 when unavailable. A first actual refusal with a known reason uses that reason's configured `maxBlocks`.

Collect proposed deliveries during preparation and charge the budget only when a still-current refusal is actually submitted. A read, an unrelated definition or a stale proposal neither fixes nor tightens the cap. When a current shared-budget obligation requiring refusal becomes known, tighten the effective cap to the smaller of the existing cap and its configured `maxBlocks` before checking delivery capacity. Count only actual shared refusal submissions in the turn. A later larger limit cannot expand a fixed cap. Recheck remaining capacity at delivery and submit nothing further against that budget when usage reaches or exceeds the effective cap.

For example, one cold actual refusal submitted before a smaller `maxBlocks` of 1 is known exhausts that tightened turn cap. Neither replacement preparation nor another refusal site restores capacity. A new turn starts a fresh budget. The terminal warning is diagnostic, delivered at most once per turn, and creates no further refusal cycle. Exhausting a shared refusal budget never creates a historical timeout outcome: only a preparation that actually reaches its deadline may freeze its still-applicable obligations, and an unrelated open checkpoint or verification obligation is still evaluated by its own rules and budget instead of being silently discarded or mislabeled as a timeout.

A timeout resolves only the preparation hold. A current independent checkpoint, verification or run-step decision still applies its own evidence rules and budget, including its existing violation accounting. Keep unresolved obligations due while the originating turn remains open. Record no review `PASS`, `VIOLATION`, cancellation or settlement because preparation expired. Preserve existing silent waiting closes when all due reviews have live coverage.

Distinguish cross-turn obligations from evidence belonging to a single turn. Mandatory reviews remain open and due across turns until their existing rules establish a current settlement. Re-evaluate them after recovery using current coverage, digests and approval evidence.

`recordNow()` acquires workspace admission before evaluating active definitions and calling their run starters. Admission can remain unavailable throughout the first close preparation, so the absence of a run record cannot establish that a turn has no applicable obligations.

At expiry, capture the originating turn's applicability facts in memory from already-observed `agent/pre-step`, `tools/result` and workspace evidence, including observations awaiting admission. Apply the same existing root-session, definition, `checkpoint-required` and `code-write` applicability rules to identify `retro` and `verify` obligations even when no run exists. Use the existing checkpoint metrics and settings, observed code writes, checkpoint freshness and verification evidence. This capture requires no admission, store access, new trigger evaluation or run starter. Before metrics can switch to another turn, synchronously preserve the originating turn's latest observed evidence; after expiry, a foreground configured check that succeeds after the last code write satisfies `verify` and removes it from the still-unfulfilled set, while new activity may still add a newly applicable obligation.

Retain each applicable obligation's originating workspace, session, turn, deterministic obligation identity, applicability context and evidence independently of any run record. Use the existing effective `obligationDedupeKey()` for the definition, session and turn within the workspace, preserving any applicable scope. The identity remains stable across preparation attempts, synthetic retries and delayed persistence. `work_checkpoint` writes only the open turn's record, and verification requires the originating turn's applicable write and check evidence. While that turn is open, genuine activity can still satisfy or invalidate its evidence under the existing rules.

When the timed-out turn actually ends, finalize each still-applicable, unfulfilled turn-bound obligation exactly once as a visible historical failure with the explicit reason `unfulfilled (close preparation timeout)`. Preserve its originating session, turn, identity, applicability context, evidence and prior violation history. Transition an existing run and step to their authenticated failure states. If no run was created, persist the historical record directly in those same terminal states using the existing authenticated format and bounded reason fields, without passing through an active run or invoking its starter. This produces no `PASS`, `VIOLATION`, cancellation, `completed` or `not-applicable` outcome. A synthetic retry alone does not end the turn or trigger this transition.

The frozen historical obligation takes precedence over ordinary session-end interruption: if the session is disposed after an actual expiry but before the queued failure is durably written, the existing run MUST NOT be left resumable as `interrupted`. Unrelated running or blocked runs in that session keep ordinary interruption and resumability. This is the narrow Run lifecycle exception in the workflows delta.

If admission or the store is unavailable at turn end, queue the terminal outcome idempotently by deterministic obligation identity and durably persist it in a host-authenticated record under `.dsh/workflows/` independent of any run record before waiting for admission. Retain the finalized evidence independently of the expired preparation and subsequent turn metrics. A Host restart reloads these signed records and retries the historical write in the background when the store becomes writable without blocking turn close, requiring another event or evaluating the trigger again. Keep the durable queued outcome until the authenticated write succeeds or the matching persisted terminal outcome is confirmed, then remove it. Before taking workspace admission, prepare authenticated history and its revision proof outside the lock; under admission revalidate currency, deterministic obligation identity and current run state, then persist under the run lock. An unrelated review start can use admission while history is prepared.

Check queued and persisted terminal outcomes by the same identity before processing delayed observations, retrying a write or starting or resuming a run. Recheck under admission before committing the historical record so competing recovery paths converge on one outcome. Releasing admission, finishing abandoned work or processing the next queue event must never create, resume, reactivate or duplicate the expired preparation's `retro` or `verify` runs or invoke their run starters. A matching persisted outcome makes a repeated write a no-op. Keep this protection separate from ordinary trigger-key release for legitimate retries.

During recovery, resolve applicability from the obligation's recorded originating turn context and evidence before ordinary stale-run processing. Prevent `recordNow()` and `advanceRun()` from applying `completeNotApplicable()` to a preserved obligation using a later turn's metrics. Exclude these outcomes from the ordinary prior-turn `retro` cancellation path. Preserve normal completion and pruning for genuinely non-applicable runs and ordinary supersession for unrelated stale runs.

A later turn with no tools or writes neither reopens nor duplicates the historical obligations, supplies evidence for them, silently approves them or inherits their close hold. Fresh genuine work creates its own obligations under the existing checkpoint and verification rules. Retained outcomes remain inspectable through run history after the current timeout warning clears.

Archive, managed merge, goal completion and other protected operations continue requiring exact current authority. Meaningful new activity or a subsequent turn can prepare fresh state without reloading the plugin.

An unconditional close on a cold projection would bypass obligations. Repeated pending steers without a retained outcome would reproduce the incident.

### D5. Distinguish synthetic retries from genuine activity

Associate each pending or timeout steer with its `workflows-gate` message source, message ID and stored preparation identity. Recognize its continuation in `agent/pre-step` only for the matching workspace, session, turn and generation. Consume that association once. Replace the text-only and absent-text shortcuts and remove unused retry epoch bookkeeping.

A synthetic step preserves the external revision and the logical close's active-trigger identities. Record `dedupe` for repeated active `turn.stopping` evaluations without invoking their run starters. Preserve the `retro` obligation identity through cancellation within that logical close. Only activity that changes close inputs counts as genuine for renewal: user input, a workspace mutation or an actual run creation/transition. Read-only tool calls, status reads and an all-suppressed `workflows start all:true` batch (`0 started`, only stored dispositions reported) MUST NOT advance external activity, invalidate the current preparation or open a new 30-second logical close. A read-only call that crosses the checkpoint-required applicability threshold does not renew that deadline: the same logical close re-checks current applicability within the original deadline and reuses shared heavy facts, so a ready decision for earlier inputs cannot bypass the newly applicable `retro` obligation. A real mutation in that work can invalidate checkpoint freshness and starts fresh preparation; repeated no-op calls cannot keep a stuck close alive.

Keep `forgetSettledTriggerKey()` in `triggers.ts` effective for cancelled and failed runs, including explicit review retries. The synthetic close guard is scoped separately from general trigger-key retention. Keep failed `task-review` runs eligible for completion coverage in `evaluateTurnCloseRules()`.

Retaining every cancelled trigger key globally would prevent legitimate explicit retries. Comparing steer text alone would suppress genuine user activity.

### D6. Evaluate applicable conditions and bound diagnostic records

Produce `definitionEventsOf()` once per observation, retaining distinct derived events such as `review.record`. In `recordNow()`, evaluate all definitions on the first pass of each definition event. Use `triggerEventMatches()` to select conditional definitions for subsequent involved changes. Record each event-kind or filter mismatch once per definition and event.

Build condition context in `condition.ts` only for applicable conditional definitions. Determine worktree and integration needs from that subset before starting expensive reads. Reuse `reviewFeedFacts`, digest, readiness and settlement results within the current preparation, keyed by change, scope and relevant revision. Preserve context validation, error reporting, involvement attribution and unconditional evaluation.

The incident-shaped ordinary `fs.change` case should fall from 42 evaluations to approximately 14. The exact count follows the installed definitions and applicable filters.

In `journal.ts`, retain the existing redaction, summary and subject shrinking, optional evidence removal and phase trimming. Leave fitting records unchanged. For oversized records, aggregate equivalent evaluations by definition or trigger ID, matched state, reason and run identity, retaining a positive `count`. Preserve distinct run links and the latest evaluation ordering.

If the compact representation still exceeds the limit, reserve space for event identity, `truncated: true` and an exact `omittedCount`. Prefer evaluations carrying `runId`, then errors, then other evaluations in deterministic order. Retain a bounded summary of omitted outcomes, including matched and total counts, and preserve `callId` and `ok` wherever they fit. Bound oversized metadata as a final fallback. Verify the serialized UTF-8 size of every candidate, including the final fallback. `capRecord()` must always return a valid bounded record for valid input.

Only diagnostic detail is compacted. Required workflow observations, trigger application, durable acceptance semantics and evidence remain complete.

Update `src/host/api.ts`, the client shapes in `src/client/panel.tsx` and `src/client/overview.tsx`. Interpret absent counts as one, weight matched and total counters by multiplicity, and expose omitted counts separately. Preserve attribution when available and label incomplete per-definition totals when omission prevents exact attribution. Never manufacture a trigger ID or run link from a summary.

Keep timeout warnings session-scoped and visible in health details and the view. Report journal writability from append and probe outcomes. A successful append restores writability after a failure. Truncation and preparation timeout do not imply a storage failure.

Raising the record cap would leave the failure unbounded. Dropping every evaluation would remove the most useful diagnostic links.

### D7. Prepare review starts outside workspace admission

Apply the same two-phase admission contract to explicit starts, trigger-driven starts, close dispatch and their resume paths through `startOrResumeReview()`.

1. Outside admission, prepare complete authenticated history and revision proof, eligibility, integration readiness, selection and covered IDs, input digest, conflict identity, settlement and candidate coverage. Carry these facts through repeated start and resume decisions. In `liveReviewCoverage()`, return empty coverage immediately when no eligible live candidates exist, preserving applicable scheduler and cross-shape overlap checks.
2. Under admission, check cancellation, ownership, history proof, current selection, reviewed inputs, conflict identity and live coverage. Reuse complete live coverage, refuse partial overlap with the covering run ID, or reserve and persist the eligible run. Preserve per-run lifecycle fencing and publish the starting reservation before release.

Release admission before snapshot creation, `advanceRun()` preparation or reviewer activation. Recheck cancellation, ownership and current authorization immediately before passing work to the configured reviewer provider.

If the prepared inputs move or freshness cannot be established cheaply, release and prepare again within the remaining deadline. Remove repeated expensive `integrationReadinessOf()` calls and the full `listAuthenticatedRunsReporting()` fallback under admission. An unprovable history cannot authorize a start.

Measure queue wait and actual lock hold separately for every acquisition, including reacquisitions and failure paths. End each hold measurement at its own release. Preserve `admission-lock.ts` timeout and `staleMs` settings, token-specific cleanup and live-holder ownership.

The operation responsible for the reported multi-minute hold remains unconfirmed. Separate measurements and injected delays must identify whether contention or work inside admission accounts for the time.

### D8. Make pending close non-actionable and bounded against no-progress loops

The observed incident combined a stalled `record-wait` preparation with a model-visible command that had no matching tool action. The model answered `retry close` with `workflows start all:true`, received only suppressed `needs_repair`/`review_error` dispositions and repeated the call. The review verdicts and unchanged-input suppression were correct; the close interface was not.

Keep the existing DSH constraint from D3: a `turn-stopping` listener cannot wait and cannot park a turn without a steer. Therefore pending readiness remains a short synthetic diagnostic, but its contract changes:

1. The text is passive and non-actionable. It never instructs a close retry, never names `workflows start` as a closing remedy, and never implies a tool call is required. It states that preparation is automatic, that findings/diagnostics retain their own repair or operator guidance, and that permitted work may continue.
2. The pending diagnostic is not a new user task. It does not reset the deadline, start another preparation, or create a new review obligation. The existing `workflows-gate` identity and Stop/disposal revocation still apply.
3. A no-progress step (read-only/status tool calls, or an all-suppressed `workflows start` with no created run) preserves the external revision and the original close deadline. Only real user input, a workspace mutation or an actual run transition supersedes the preparation. A genuine edit while findings await repair therefore proceeds normally and starts fresh close preparation for the changed inputs.
4. An all-suppressed batch result directs repair for current `FINDINGS` and operator/owner recovery for terminal `ERROR` under `require-repair-before-rereview`; it does not tell the model to retry closing. The close gate never grants `PASS`, a `VIOLATION` release or protected-operation authority through the pending path.
5. Timeout diagnostics identify the oldest incomplete significant record ticket when the preparation is in `record-wait`, using one 30-second source of truth. This makes the next reproduction diagnosable instead of showing only `0/1`.

The cost of one extra model step on a cold pending close remains. It is acceptable only while bounded by the single 30-second preparation and unable to renew itself through no-op calls. If DSH later exposes a host-only turn hold, delivering pending readiness without a model step is the simpler follow-up; this change does not require a DSH API change.

### Design return after the second task review

The second independent task review reproduced nine P0 findings in the Host close and admission paths. The contract in D1–D7 is sound; the implementation mixed four concerns that must stay separate, so the repair returns to the design invariants rather than adding local patches:

- **Observation, application and boundary.** `record()` must register the observation and assign its ticket without awaiting heavy trigger application, workspace admission or another session observation's deferred stop work. Significant applications keep one causal FIFO per session; ordinary diagnostic `tools/result` observations keep their `callId` and continue independently of close preparation. Every ticket reaches a terminal outcome exactly once (`applied`, `skipped` or `failed`), advances the boundary, and wakes waiters; a failed significant application is recorded as a gap and reconciled before a close gate relies on that boundary. Stop, disposal and session replacement propagate cancellation through application, admission wait, Git/digest/settlement checks, start and every pre-write/pre-activation check. The attempt deadline cancels its admission wait, automatic start and pre-write/pre-activation checks and stops publishing; an in-flight shared file-fact computation may finish so a later close can reuse it.
- **Sealed close result and budget.** A close result is sealed when its rules have established it; the optional prompt refresh and an unfinished attempt may not delay or discard an established independent refusal. Delivery happens through one ownership- and generation-checked submission step, with shared refusal budget charged only when a current refusal is actually submitted; timeout warnings are diagnostic and spend none of that budget. Pending and timeout continuation identities are consumed once per attempt.
- **Obligation lifecycle.** Observed applicability facts are preliminary until the close preparation actually expires. Expiry freezes only applicable, unfulfilled obligations of the originating turn and keeps them until that turn is confirmed ended. Early idle, a synthetic retry or a later turn clears only preliminary facts and never creates a historical timeout failure; once finalized, the deterministic outcome is written once and blocks later creation, resumption or reactivation of the same expired work without blocking genuine new obligations.
- **Admission and recovery transactions.** Review preparation gathers authenticated history and revision proof, selection, settlement, readiness, candidate coverage, digest and conflict identity outside workspace admission and run locks; empty whole-scope coverage returns before any digest computation. Admission is taken once for the final freshness check, live-coverage decision (including candidates that appeared during preparation), reservation and authoritative write, and is not released between that final check and the write. Concurrent starts produce one live winner or a partial-overlap refusal naming the covering run. Integration readiness, digest and conflict identity belong to the checked revision; movement re-prepares within the remaining deadline or refuses safely. Recovered-run reconciliation prepares its record, conflict, worker and Git evidence outside the locks, then revalidates the run's freshness under admission and its run lock before publishing, using the same cancellation and ownership guards.

Earlier approvals on the rebased branch are superseded; fresh whole-spec, task and integration review evidence must be earned on the repaired inputs.

The follow-up rework after independent review adds these binding invariants:

- **Journal canonical output.** Metadata restoration is attempted on every successful bounded candidate after summary/subject shrinking, phase trimming and evaluation omission, so a fragment that fits with original subject and empty summary always keeps that subject. Redaction detects cycles per active ancestry, not by global object identity: repeated shared evaluation objects are redacted per occurrence and retain their identity and multiplicity for aggregation and API counters.
- **Sealed decisions and timeout obligations.** A ready publication clears only preliminary capture; obligations frozen by an actual deadline expiry survive until the originating turn ends and are finalized once then. Pending readiness diagnostics never spend the shared refusal budget and never freeze obligations as a timeout; only genuine deadline expiry does. An independent checkpoint or verification obligation remains governed by its own rules and budget even when shared review refusals are exhausted. Failed significant applications advance the boundary only through an explicit gap record; the close gate does not run while any captured failed ticket remains unreplayed, and a failed ticket's terminal status is immutable. Reconciliation retries within the original deadline and expiry delivers the normal warning when the gap persists. Delivery charges shared refusal budget only after the corresponding `agent.steer` succeeds.
- **Cancellation and admission transaction.** Attempt cancellation propagates through Git and settlement work, due-state writes, automatic review activation and provider hand-off; a cancelled attempt performs no late due persistence or enqueue. Review preparation gathers history, selection, readiness, digest, conflict identity and coverage before the final admission hold; the final recheck repeats integration readiness when admission was released, a whole-scope candidate requires a concrete current digest (unavailable digest is not coverage), and a conflict identity gathered during preparation must match the authoritative identity at commit. Due writes recheck the attempt signal after every asynchronous Git/settlement read. Heavy file-derived review facts are shared across attempts by their input revision, so an attempt that reaches its deadline stops publishing without discarding an in-flight fact computation that a later close can reuse; Stop and disposal still cancel the shared work.
- **Recovery and historical failures.** Startup recovery publishes every authoritative transition, including interruption when no reconciled record was prepared, under both admission and the run lock after re-reading the authenticated run; a terminal or cancelled run is never overwritten. Completion reconciliation requires a positive fresh coverage proof and never finalizes from a negative preparation. A persisted historical close-preparation timeout failure is terminal for resume and is not reopened by explicit or recovered resume.
- **Plan ownership and order.** Task 5.6 owns every source and test whose content defines its result, including `AGENTS.md`, the working-principles contract/skill and budget regression; generated copies are owned by the final integration group. The integration checks remain the last serial group in the task plan.

### Design return after the close-retry investigation

The follow-up session investigation confirmed that review `FINDINGS`/`ERROR` suppression and repair handoff were working, while close preparation stayed in `record-wait` (`0/1` processed) and pending steers repeatedly re-entered the model. The binding additions are:

- **Passive pending text.** Pending readiness is a notification about automatic host work, not a command to close or start reviews. It must not name `workflows start` as a close remedy. Repair guidance comes from the settled review disposition.
- **No-progress does not renew close.** Read-only/status steps and an all-suppressed `workflows start` batch do not advance external activity or create a fresh deadline. Real edits, commits, user input and actual run transitions still do.
- **Diagnosable deadline.** Use one 30-second value and name the oldest incomplete significant record ticket (kind and age) in the timeout warning and health/API details.
- **Cross-change guidance.** The all-suppressed batch response and every repair presentation follow `require-repair-before-rereview`; `FINDINGS` directs repair and terminal `ERROR` directs the applicable operator/owner recovery. Neither grants approval or asks for repeated close/start calls.

### Review repair invariants

- **Cross-session isolation.** A session's genuine user input advances only that session's activity revision, not a shared workspace epoch that would supersede another session's unrelated close preparation. Shared workspace mutation, confirmed Git commits and actual run transitions still invalidate affected facts.
- **Historical outcomes and run state.** Finalized timeout obligations are durably queued in host-authenticated records independent of run files and reload after a Host restart without another event. Their terminal failure takes precedence over ordinary session-end interruption; unrelated runs remain resumable. Finalization preserves the latest originating-turn evidence before metrics switch to a new turn, so a successful post-expiry verification is not recorded as a historical failure.
- **Logical close obligation identity.** Obligations actually activated during one logical close are retained separately from the general trigger `seen` map. Cancellation may release general trigger keys for genuine retries and reviews, but an unchanged synthetic retry in the same logical close cannot restart an already activated `retro` or `verify` obligation; genuine new activity or a new logical close clears that retention.
- **Cancellation and persistence.** Stop and disposal cancel review preparation, Git digests, settlement reads and review-diagnostic writes. Review mode and phase writes re-check attempt cancellation/ownership after acquiring the run lock, after reading the run, and at the write boundary; no late diagnostic is committed after Stop.
- **Diagnostic fast lane and matching.** Both ordinary-result routing points use the full event/filter match (`triggerEventMatches`) against active definitions, so an active trigger whose filter does not match never pushes an ordinary result onto the significant admission FIFO. The filter-mismatch evaluation and the tool result with its `callId` remain journaled while admission is held.
- **Two-phase direct resume.** Direct resume of a review step prepares authenticated history, readiness, conflict identity and coverage outside admission and run locks, then under admission revalidates currency/ownership and live coverage. Complete coverage reuses or names the live winner; partial overlap names the covering run. `integrationReadinessOf` never runs inside the run lock, and fixed run identity is preserved.
- **Admission instrumentation.** Every acquisition, including automatic `fs.change` work and retried or failed waits outside an open step, records separate `shared-wait` and `shared-hold` spans in a bounded standalone trace when no step trace exists.
- **Combined verification.** The isolated load scenario uses one shared large store/journal, 2,149 signed runs, 15- and 18-change involvement, concurrent sessions, full tool lifecycle, delayed Git/digest/settlement work and both locks. It asserts actual sequential ordinary listener returns at p95 ≤ 2 ms and maximum ≤ 10 ms as well as close p95 ≤ 5 ms and maximum ≤ 15 ms. A real-catalog `fs.change` regression checks evaluation counts before compaction and absence of unnecessary context/Git/readiness reads.
- **Genuine activity classification.** Only DSH message sources `user` and `user-question-reply` count as genuine user input; service notifications such as session-review or goal-continuity messages do not renew a close. Shell write recognition masks shell arithmetic expansions so comparison expressions are not writes, while preserving real redirections. A confirmed successful Git commit refreshes close inputs; status-only commands, failed commits and dry runs do not.
- **Safe timeout identity.** Blocking-ticket identity is accepted into the warning only when it is a bounded safe token that survives journal redaction unchanged; otherwise it is omitted. The timeout summary must retain deadline, phase, counters, ticket kind and age after journal processing.
- **Regression fidelity.** Lifecycle tests deliver the actual pending `workflows-gate` steer through `agent/pre-step` before the source repair, so synthetic continuation identity is genuinely exercised. The read-only observability surface is reconciled with the close protocol: close-preparation diagnostics may be journaled without a run, while no shadow trigger ever steers, refuses or acts.

## Risk posture

Deployment is a local single-user desktop Host with concurrent sessions and workspace operations. This change introduces no external services or credentials. Existing reviewer providers remain the external trust boundary. Activation requires current authorization, ownership and cancellation checks under the existing provider contract, including after admission is released.

Diagnostics remain bounded and redacted under `.dsh/workflows/`. The Host API exposes only bounded diagnostic metadata within the requesting session's existing access scope. Credentials, file contents and the Host key must never appear in these diagnostics or responses.

In-memory preparation and unclaimed pending messages are ephemeral and may be discarded on invalidation or shutdown. Durable run records, evidence and approvals remain authoritative under their existing authenticated transitions and format. Losing or corrupting durable state, concealing an unfulfilled obligation, exposing protected data or granting authority from stale state is unacceptable.

Any reproduced in-envelope freeze, hang, unauthorized side effect, durable data loss or protected-data exposure is P0. P1 is limited to visible, diagnosable defects that grant no authority, hide no loss and violate no safety requirement.

## Risks / Trade-offs

- Immediate pending delivery can cause an additional model step on cold state. Early preparation, passive wording, no-progress non-renewal, shared delivery accounting and a retained terminal outcome bound this cost.
- Cancellation can race with a late worker result. Attempt ownership checks and commit-time freshness checks prevent stale publication and replacement cleanup.
- Shorter lock holds introduce more opportunities for inputs to move. Re-prepare outside the lock and refuse unproven starts when the deadline expires.
- Diagnostic compaction can lose individual reasons in extreme records. Preserve actionable links first, report exact omitted multiplicity and expose incomplete attribution.
- A turn can finish while work remains due. Visible warnings, retained unfulfilled turn-bound outcomes and unchanged protected-operation checks prevent that outcome from being interpreted as approval.

## Migration Plan

Target the next patch release on 7.11.1 (`7.11.2`, or the next unused patch if `origin/main` has moved). No persisted run, configuration or journal migration is required. Journal count, omission and warning fields are additive. Existing version-one records remain readable. Rollback uses the prior package version without deleting workspace or session state.

Update `docs/workflows.md` with immediate close delivery, timeout behavior, admission measurements and the diagnostic record contract. Preserve the existing handler budgets.

### Verification and reproduction

Use an isolated Host with live Workflows disabled. Reproduce the incident on the baseline and repeat the same scenario after implementation.

- Seed at least 2,149 signed runs, a large journal and separate 15-change and 18-change involvement cases. Run concurrent sessions with held admission and run locks and delayed Git, digest and review settlement operations.
- Exercise `agent/pre-step` → `tools/pre-execute` → `tools/execute` → `tools/result` → next `agent/pre-step` → `agent/turn-stopping` → pending close retries. Measure actual sequential listener return time and handler own work. Verify ordinary handlers meet p95 ≤ 2 ms and maximum ≤ 10 ms and close meets p95 ≤ 5 ms and maximum ≤ 15 ms.
- Verify ordinary tool results retain their call IDs during slow preparation, significant prior events remain ordered, and unchanged retries start one heavy evaluation and no duplicate `retro` or other active run.
- Cancel review runs, release locks and retry close without reload. Exercise expiry, Stop, disposal, stale completion and session replacement. Check warning delivery, budget accounting, continued protected-operation refusal and recovery on meaningful activity.
- Time out a substantial code-writing turn with outstanding `retro`, `verify` and review work. End the turn, then close a turn with no tools or writes. Verify the two original turn-bound outcomes remain visibly unfulfilled, the review remains due, and later genuine work creates fresh obligations without changing the historical outcomes.
- Hold admission through the first close deadline and actual turn end after four tool calls including a code write, with no checkpoint or verification. Confirm neither run exists at expiry, one warning is delivered and close finishes while admission remains held. Release admission without submitting another event and verify one authenticated historical failure per applicable obligation with its original identity, context, evidence and timeout reason. Process the next queue event and retry persistence. Verify no duplicate, reactivation, run-starter invocation, `PASS`, `VIOLATION`, cancellation, `completed` or `not-applicable` outcome for the expired work. Confirm later genuine work creates fresh obligations.
- Submit cold pending readiness diagnostics at the default cap of 3, then discover a current shared-budget obligation with `maxBlocks` of 1. Verify pending diagnostics spend none of that refusal budget and freeze no timeout obligations; verify no second actual refusal once the budget is spent, no expansion by a later larger limit, independent obligation budgets and a fresh budget on the next turn.
- Replay the incident with a scripted model that calls `workflows start all:true` on every pending readiness diagnostic: verify the diagnostic names no close/start action, the all-suppressed result does not renew the 30-second deadline or create a run, and the turn reaches one terminal outcome without a repeated tool loop. Replay a second scripted model that responds with a source repair: verify the edit proceeds and starts fresh preparation. Verify the timeout warning names the oldest incomplete significant record ticket (kind, age) or states none, renders the actual 30-second value consistently, and never pairs `30s` with `120 seconds`.
- Exercise explicit and automatic review starts with delayed readiness, changing selection, history and conflict heads, competing coverage and cancelled starts. Verify an unrelated eligible operation can acquire admission during preparation. Record each acquisition's wait and hold separately.
- Exercise 42 and 76 trigger evaluations, distinct run IDs, errors, repeated rows, multibyte metadata and real append failures. Verify serialized record size, deterministic omission counts, correct API and overview counters, retained links and writability recovery.

Extend the existing Host lifecycle, handler budget, admission, trigger, condition, journal, health, API and client overview suites. These are acceptance criteria for implementation. No implementation or benchmark results are part of this planning change.
