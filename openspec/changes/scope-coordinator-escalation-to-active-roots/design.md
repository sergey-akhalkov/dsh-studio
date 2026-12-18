# Design

## Context

The [proposal](proposal.md) describes the motivation for narrowing escalation eligibility and limiting unsolicited turns.

The coordinator Host plugin currently selects and notifies Sessions as follows.

- In `lifecycle.ts`, `#liveRoots(workspace)` discovers every live root in the workspace on the current Host. `escalate()` excludes the caller and coordinator managers, records the remaining peers alongside the asker as participants, and sends an opening notice to every selected peer when manager selection succeeds.
- `#selectManagerLocked()` can reuse a running manager whose agent has moved. The selected agent can also move while `escalate()` persists the topic. The existing question send trusts the stored workspace in both cases.
- `#scopeFor()` registers a persistent `boardText: () => this.#deps.board.render(workspace)` callback. In `scope.ts`, `coordinatorPromptText()` invokes it on every system-context assembly. `Board.render()` in `board.ts` includes open topic IDs and question text. `#succeed()` also renders the board directly for handover.
- In `notices.ts`, `deliverNotice()` injects context into running agents and starts a follow-up turn for idle agents, regardless of the recipient's role. It returns `false` on a rejected or throwing send. `escalate()` currently ignores the question delivery result before sending peer notices and reporting success.

The structural cause of the workspace disclosure is that scope registration captures a workspace without checking the recipient's continuing authority to read its board. The callback survives a move, retirement, or replacement. Blocking `inject` and `followup` alone leaves this independent path available whenever the old Session's system context is assembled.

Settlement creates durable delivery records for all participating roots before closing the topic. `#deliverOutcomes()` attempts immediate delivery through `#deliverOne()`. Periodic `evaluate()` calls and agent adoption through `adopt()` retry pending outcomes through `#deliverPending()` and the same per-recipient delivery path.

The Host wiring in `index.ts` already supports adoption and periodic evaluation. The board in `board.ts` already persists the asker, participants, and delivery completion markers. These mechanisms provide the necessary information and retry behavior for the revised policy.

This change supersedes the original coordinator design's permission to wake idle peers while preserving the coordinator's ability to receive work and the asker's ability to receive its requested outcome.

## Goals / Non-Goals

**Goals**

- Restrict escalation peers to running root Sessions in the caller's workspace and Host.
- Keep questions and live board data in the topic's workspace and Host through selection, publication, dispatch, handover, and every subsequent system-context assembly.
- Restrict live board access to the current coordinator with a live agent in the workspace. Preserve the ordinary chat history of previous coordinators.
- Preserve saved decisions and deadline precedence during coordinator changes while keeping the new, undispatched escalation available for a successor or its own fallback.
- Report successful escalation and send opening notices only after the coordinator accepts the question. Settle confirmed rejection through the existing failure fallback.
- Prevent opening notices, outcomes, and retries from waking idle peers.
- Preserve wake permission for the coordinator receiving work and the asker receiving its requested outcome.
- Retain durable outcomes and duplicate-delivery protection across activity transitions, adoption, and Host restarts.
- Apply the same delivery policy to new and previously persisted topics.

**Non-Goals**

- Changing root caller eligibility, rotation thresholds, or coordinator lifecycle rules beyond treating a workspace mismatch as manager unavailability and enforcing current-manager access to live board data.
- Changing decision authority, fallback deadlines or outcomes, claims, leases, or write scope.
- Deleting, rewriting, copying, or automatically archiving a previous coordinator's transcript.
- Changing pinning, sidebar presentation, or Session ordering.
- Introducing configuration, UI, dependencies, storage schema changes, additional timers, or cross-Host coordination.

## Decisions

### 1. Determine peer eligibility at escalation time

Keep `#liveRoots(workspace)` responsible for discovering live roots in the current Host and workspace. Apply the activity requirement in `escalate()` when selecting peers.

An eligible peer satisfies all of the following conditions.

- It is a root Session in the caller's workspace and Host.
- Its Session ID differs from the caller's.
- It is neither a current nor a retired coordinator manager.
- Its agent has `status === 'running'` at selection time.

Subagents remain excluded through the existing root checks. Pin membership has no effect on eligibility. Pins represent UI grouping and ordering, and the coordinator itself is pinned.

When the eligible peer set is empty, return `no peers` before manager selection or publication. Create or resume no coordinator, record no topic or claim, send no notice, and wake nobody.

Otherwise, construct the topic's deduplicated participants from the asker and the selected peers. Preserve the existing workspace lock and serialized publication sequence for manager selection, topic persistence, claims, generation membership, and question recording.

Keeping activity checks local to escalation preserves the existing meaning of liveness for coordinator lifecycle management.

### 2. Verify coordinator authority, workspace membership and question acceptance

#### Selection and dispatch

In `#selectManagerLocked(workspace)`, check `#inWorkspace(agent, workspace)` after live lookup or resumption and before reusing the current manager. Check newly created coordinators and successors against the same workspace. Use the live agent's current working directory to verify membership because the board records the manager's original workspace.

Selection remains provisional during publication. In `escalate()`, immediately before sending the question, verify that `board.currentManager(topic.workspace)` identifies the selected Session, its agent is still live on this Host and `#inWorkspace(selected.agent, topic.workspace)` succeeds. Perform the final check with no intervening `await` before initiating the send. Recheck any successor at dispatch.

If the check fails, call neither `inject` nor `followup` on the ineligible agent. Under the workspace lock, confirm the moved manager is still current before settling its prior topics and retiring it. If another manager has already taken over, preserve that manager's authority and use normal selection to obtain an eligible coordinator.

Never reuse a moved manager solely because it is running.

#### Prior topics and the new escalation

Follow the existing failed-resume order when the current manager has moved. Complete its prior open topics through `#closeTopicLocked()` under the workspace lock, preserving the existing precedence for each topic.

1. If `board.decisionFor(topic.id)` returns a saved decision, finish the close from that decision without recording another outcome, even if the deadline has since passed.
2. Otherwise, if the configured answer deadline has been reached or passed at the serialized close, record `timeout`.
3. Otherwise, close the prior topic by fallback with reason `unavailable`.

This order applies at reuse and at dispatch, including when a deadline expires before the next periodic `evaluate()` call. Use the existing close path to preserve claims, leases, outcome delivery obligations and the single recorded decision.

Mark the moved manager retired after processing its prior topics, then use normal selection to create or resume an eligible successor in the original workspace.

`#closeOpenTopics()` currently covers every open topic in the workspace. Exclude the current, undispatched escalation by topic ID from the prior-topic sweep when it has already been published. A mismatch detected before publication precedes creation of the new topic.

Keep the new topic's original ID, question, opening time, asker, participants and claim. Record those roots in the selected successor's generation and route the same open topic to it without publishing a second question record.

Keep the existing `ManagerUnavailableError` handling for failed creation or resumption. If no eligible coordinator or successor can be selected, record the question and topic if needed and settle that same new topic once through the existing `unavailable` fallback. Its own saved decision and deadline checks still apply. Send no opening notices. Deliver the fallback outcome through the same role and activity checks as a decision. Storage errors still propagate.

#### Question acceptance

Await the boolean returned by `deliverNotice()` for the question itself. Use `inject` for a running coordinator or `followup` for an idle coordinator. Only a `true` result permits peer opening notices and an `escalated` result identifying that coordinator and topic.

A confirmed `false` result means the attempted question delivery failed. Do not retry through the other send method, send opening notices or report successful routing. Settle the recorded topic once through `#closeTopicLocked()` under the workspace lock with fallback reason `failure`. Preserve saved-decision and deadline precedence.

Return `{ kind: 'unavailable', text, topicId }` without a coordinator ID. Keep the question, participant list, claim and recorded outcome. Use the ordinary outcome delivery path, including durable deferral for an idle non-asker.

This uses the existing failing-coordinator fallback without introducing a new fallback reason, rotation threshold or retry queue. A rejected outcome delivery remains a separate, retryable delivery obligation.

### 3. Make wake permission depend on the recipient's role

Determine wake permission from the purpose of the notice and the recipient's role. Enforce that permission in the shared notice dispatch path using the agent's current status. The following rules apply to recipients in the topic's workspace and Host.

| Notice and recipient | Running | Idle |
| --- | --- | --- |
| Current eligible coordinator receiving a topic or handover | `inject` | `followup` allowed |
| Selected peer receiving an opening notice after question acceptance | `inject` | Skip |
| Asker at topic opening | Tool result only | Tool result only |
| Asker receiving an outcome | `inject` | `followup` allowed |
| Other participant receiving an outcome | `inject` | Keep pending |

The coordinator normally remains idle between topics and must be able to start work on demand. The asker explicitly requested the decision and may receive it after its original turn ends. Other participants receive coordination context only while working.

The selected peer set establishes topic membership at escalation time. During manager selection, board writes, or earlier notice deliveries, a peer can become idle or move to another workspace while still running. In `escalate()`, immediately before sending each peer's opening notice, recheck `#inWorkspace(peer, topic.workspace)`. Skip the notice if the check fails. For peers still in the topic's workspace, recheck activity at dispatch and ensure that a running-only send cannot enter an unconditional idle `followup` branch. Outcome delivery already checks workspace membership in `#deliverOne()`.

Opening notices remain transient. A skipped opening notice creates no durable delivery record and does not remove the peer from the topic.

Filtering exclusively at escalation would leave subsequent activity transitions and retries able to wake idle peers. Disabling every idle follow-up would prevent the coordinator and asker from receiving work and requested outcomes when needed.

### 4. Preserve durable outcomes through the existing delivery path

Use the stored `topic.asker` to determine whether an outcome recipient may be woken. Apply this rule through the shared `#deliverOne()` and `#sendOutcome()` path for coordinator decisions, fallback outcomes, immediate delivery, periodic evaluation, adoption, and recovery.

Continue creating delivery records for every participating root before closing the topic. A decision can settle successfully while individual deliveries remain pending.

For an idle non-asker whose outcome has not been accepted, preserve the delivery record without `deliveredAt`. Call neither `inject` nor `followup`. When a subsequent attempt finds the participant running, inject the outcome and record successful delivery.

Preserve the existing delivery safeguards.

- Serialize each topic and recipient pair and re-read its delivery record under the lock.
- Require a closed topic and a recipient in the topic's workspace and Host.
- Retain `MAX_NOTICE_ROOTS = 20` as the immediate-delivery budget. Remaining deliveries stay eligible for retry.
- Retain the stable notice identity `coordinator-outcome:<topicId>:<sessionId>`.
- Set `deliveredAt` only after successful acceptance or evidence in the Session log or accessible inbox queues that the Session already accepted the same notice.
- Preserve existing send failure handling so failed deliveries remain retryable without preventing delivery to other recipients.

Receipt evidence spans the Session log and the recipient agent's accessible inbox queues. `#noticeConsumed()` (or the shared receipt check) MUST search `deriveMessages()` and both `inbox.nextStep` and `inbox.nextTurn` for the stable notice ID. An `inject` accepted into a running agent's queue may sit there until the next step before appearing in history. When a marker write fails after that acceptance, retries, periodic `evaluate()`, and `adopt()` MUST find the queued ID, record `deliveredAt`, and call neither `inject` nor `followup` again. Once the queue drains, the Session-log check completes the marker with the same stable ID. Preserve recipient locks, workspace/Host checks, stable notice identity, and the existing receipt-before-marker recovery. The host adapter must inspect the queues when exposed by the installed agent contract.

Removing idle participants during settlement would discard outcomes owed to roots that participated when the topic opened. A separate deferred-notice queue would duplicate the board's delivery records and introduce another recovery mechanism. Reusing the existing records preserves both durability and recovery semantics.

### 5. Retain the existing Host and public contracts

Keep the existing adoption hooks and 60-second evaluation interval in `index.ts`. They already provide opportunities to retry pending deliveries after an agent resumes work or the Host recovers its board.

Update the description in `coordinatorToolDefinition()` in `index.ts` to explain that peers must be other running roots in the same workspace and Host, excluding coordinator managers, and that escalation returns `no peers` when none qualify. Preserve the `coordinator` tool schema, its `escalate` and `decide` actions, canonical text output, and asynchronous escalation contract.

After the current in-workspace coordinator accepts the question, the tool text identifies that coordinator and the original topic. The asker continues working and receives the eventual outcome separately.

When no eligible coordinator or successor can be selected, or the selected coordinator rejects the question, `escalate()` returns `{ kind: 'unavailable', text, topicId }` without a coordinator ID. The tool exposes only `{ text }`, reporting unavailability and the recorded topic ID. The durable decision records the applicable fallback reason under the existing close rules.

Keep the bounded coordination message content, the existing `coordinator` notice source, and the authority statement. Decisions remain advisory outside the lease table and never authorize destructive actions.

The existing `TopicRecord` and `DeliveryRecord` fields fully describe the delivery obligation. No persisted activity snapshot, wake permission flag, or schema version change is necessary.

### 6. Gate every agent-facing board read by current authority and live workspace membership

Use a single synchronous gate in the coordinator lifecycle for every read of live board or decision data intended for an agent, including rendered system context, handover, and tool results such as `decide`. The gate takes the original workspace and the intended recipient's Session ID. Bind that identity when installing the scope through `#scopeFor()` for creation, resumption, recovery and adoption.

On each invocation, perform the following checks before calling `board.render(workspace)`.

1. Resolve `board.currentManager(workspace)` and require its Session ID to equal the intended recipient's ID.
2. Resolve that Session's live agent through this Host's `agents.get(sessionId)`. Require the resolved agent to belong to that Session.
3. Require `#inWorkspace(agent, workspace)` to succeed using the live working-directory service.

Only after all checks pass may the gate render the board. Return the existing full workspace rendering within its current size limits, including the manager, open questions, claims, holders and recent decisions. Neither idle status nor pinning prevents an authorized coordinator from reading its board.

If authority, liveness or membership cannot be established, return no live board content. A failed directory lookup, a missing agent, an old manager record or a workspace mismatch must all withhold the board. Do not cache an authorization result or a rendered board in the scope.

Apply this gate at every existing agent-facing board-data site.

- In `lifecycle.ts`, replace the unconditional `boardText: () => this.#deps.board.render(workspace)` closure with a callback bound to the workspace and recipient Session ID that invokes the gate on every read. `coordinatorPromptText()` in `scope.ts` continues to assemble context dynamically through `options.boardText()`. Preserve the scoped `ask_user_question` guard.
- In `#succeed()`, obtain handover content through the same gate for the successor immediately before dispatch. If the gate denies access, omit the handover entirely, including the wake-up. Never construct or send a handover containing an unauthorized rendering.
- In `decide()`, before resolving or returning any topic identifier, topic state, saved decision, holder, outcome text, or error that reveals existence or state, verify current-manager authority plus live Host and workspace membership for the caller. This includes `#outcomeText(saved)` and interrupted-close repair paths. On failure return a generic refusal with no topic or decision details, mutate nothing, and do not disclose existence or state. Internal recovery (`evaluate()`, `#finishClose`, saved-decision completion) remains permitted to repair and close the board; an authorized current successor can read and publish.

Audit all coordinator Host calls to `board.render()` and all agent-facing result paths such as `decide()` and `#outcomeText()` so system context, handover, decision results, and any other agent-facing data share this gate. The board's internal persistence, recovery and settlement operations continue to use their existing record access.

A moved agent loses access as soon as its live workspace differs, even while the manager record is still current. Retirement or replacement independently removes authority, including if the old agent stays in or returns to the original workspace. The successor gains access when it is the current manager and its live agent belongs to that workspace on this Host.

The gate changes future live context assembly only. Keep the predecessor's accepted messages and user-authored chat constraints intact and readable through ordinary chat and history. Do not delete, rewrite, automatically archive or copy its transcript. A denied read produces no notice, follow-up turn or other wake-up.

Verify the boundary by retaining both scopes across a manager move and replacement. After opening a distinct question under the successor, the successor's `boardText()` must include the new topic ID and question. The old manager's `boardText()` must contain neither, and its recorded chat messages must remain unchanged. Also reproduce an expired topic with `failPutOnce('messages')` interrupting close after a timeout is saved: a moved coordinator calling public `decide` with the known topic ID receives a generic refusal without topic or decision details and mutates nothing, while internal recovery or the authorized successor can still finish the saved close.

## Supported envelope and severity

The happy path is a root escalating alongside at least one other running root in a single workspace within a single Host process. The coordinator accepts the question, settles it autonomously, and delivers the outcome according to each participant's role and current activity.

Acceptance scenarios cover empty and mixed peer sets, pin independence, root and Host isolation, activity and workspace changes between selection and dispatch, permitted coordinator and asker wake-ups, fallback including failed manager selection and rejected question delivery, repeated evaluation, adoption, historical topics, and recovery after a Host restart. They also cover successful deferred delivery without duplication.

Both coordinator moves are in scope. A running manager may already be outside the workspace at reuse, or a selected idle or running manager may move while the topic write is paused. Neither may receive the new question through a notice, handover or dynamic board context while outside the workspace. A retired or replaced manager remains ineligible for live board data even if it returns.

Acceptance covers successful succession and failed succession with the newly opened topic settled as `unavailable`. Prior topics complete from saved decisions first, close as `timeout` at or past their deadlines, and otherwise close as `unavailable` on the manager move. This includes a move after deadline expiry and before the next periodic evaluation.

A live in-workspace coordinator can reject its attempted question delivery. Acceptance covers both rejected idle `followup` and rejected running `inject`, a single `failure` fallback for the newly opened topic, an unavailable result without a coordinator ID, and no peer opening notices.

Tool results that expose board or decision data follow the same authority checks as system context and handover. Acceptance also covers queued inbox receipt recovery for a notice injected before history ingestion, including marker repair without a duplicate send.

Activity, current-manager authority and workspace membership are observed at the relevant selection, dispatch, delivery attempt or dynamic context assembly. The design makes no guarantee of continuous activity between observations, immediate delivery upon resumption, or coordination across Hosts.

The [review severity rubric](../../../docs/workflows.md#review-severity-rubric) applies. Only a reproduced in-envelope P0 blocks approval. This includes demonstrated loss or corruption of persisted state, a gate or security bypass, a contradiction of a recorded stop, or a main-path crash. Limited-impact behavioral defects are non-blocking P1 observations. Speculative interleavings without a reproduction are P2 hardening concerns.

## Risk posture

### Deployment and trust model

The supported deployment consists of one Host process serving one user, with board storage local to that Host and one workspace per topic. Multiple independent agent Sessions can coexist on the same Host. Each Session is a separate trust boundary for coordination context and permission to start a turn.

A shared user, a shared Host, a historical manager record, a pinned Session or an installed scope does not independently grant access to another workspace's current board. The current-manager record and the recipient's live Host and workspace membership jointly establish authority to read it.

The relevant threats are ordinary workspace transitions acting on retained Session scopes, stale manager selections, replacement during publication, and activity changes during asynchronous delivery. The design covers these transitions without requiring a malicious Host, a compromised storage service or coordination between processes.

### Disclosure and state-loss criteria

A reproduced disclosure occurs when the plugin supplies a workspace's new question, live board data, or saved decision details to an unauthorized Session through an injected message, a follow-up, a handover, dynamically assembled system context, or a tool result such as `decide`. A moved manager reading a new question through an existing `boardText()` callback qualifies even if it receives zero new notices. A retired manager reading the successor's board in the original workspace or receiving a saved decision through `decide` also bypasses the authority boundary.

An authorized predecessor's earlier transcript remains readable. Retaining those previously accepted messages is intentional. The plugin must withhold subsequent live board data without deleting or rewriting history.

State loss or corruption includes losing a published topic or its claim during succession, replacing a saved decision, recording incompatible or duplicate outcomes for one topic, discarding a pending delivery without acceptance or receipt evidence, duplicating a notice already accepted into an inbox queue before its marker was written, or deleting a predecessor's chat history. A skipped transient opening notice and an intact pending outcome for an idle peer are intended behavior.

Starting an unauthorized turn, including waking an idle peer or sending an unauthorized handover during a workspace transition, violates the delivery policy. Assess the reproduced impact under the review rubric. A demonstrated bypass of the workspace or current-manager disclosure boundary is a P0.

### Repair budget

Only a reproduced in-envelope P0 blocks approval. Repair a blocking defect at the shared boundary responsible for all affected paths and cover the reproduction and equivalent paths in the same repair.

The additional P1-only fix budget in a repair round is zero. Schedule or defer non-blocking P1 observations in the designated local records without editing reviewed inputs solely to address them. The explicitly requested rejection contract and regressions form part of this revised plan.

Each review unit receives the initial review and at most one repair and re-review under the repository workflow. A surviving P0 returns to design or parks the change. Only a current PASS approves the unit.

## Risks / Trade-offs

- [A running manager moved before reuse] → Check the live or resumed agent before reuse, finish saved decisions, apply `timeout` to overdue undecided topics and `unavailable` to the remaining prior topics, retire the manager and seek a successor in the original workspace.
- [A selected manager moves during publication] → Recheck immediately before the question send. Withhold both send methods from the moved manager and preserve the current topic for an eligible successor or its own `unavailable` fallback.
- [A persistent coordinator scope outlives its authority] → Gate every dynamic board read by current manager identity and live Host and workspace membership. Withhold live board data while preserving the Session's previous transcript.
- [A moved coordinator calls `decide` for a saved result] → Apply the same authority gate before returning any topic or decision text. Return a generic refusal with no topic or decision details and keep internal recovery available.
- [A successor moves before handover] → Use the same board gate immediately before handover. Skip unauthorized rendering and delivery without waking the recipient.
- [A manager moves after a prior deadline but before evaluation] → Apply the existing serialized close precedence independently to each prior topic. Exclude the newly opened, undispatched topic from the prior-topic sweep.
- [An eligible coordinator rejects the question] → Check `deliverNotice()` before reporting success or sending opening notices. Settle the recorded topic through the existing `failure` fallback and report unavailability with its topic ID.
- [A selected peer becomes idle before receiving its opening notice] → Recheck status at dispatch, skip the transient notice, and retain the participant's eventual outcome obligation.
- [A selected peer moves to another workspace while running] → Recheck workspace membership before dispatching its opening notice. Skip the notice and retain the original participant list.
- [A non-asker remains idle indefinitely] → Keep its outcome durably pending until an eligible retry succeeds. Indefinite deferral is the intended cost of preventing unsolicited turns.
- [A pending delivery is retried concurrently or after an interrupted completion write] → Preserve recipient locking, stable notice identities, Session-log and inbox-queue receipt checks, and completion markers. Search `inbox.nextStep` and `inbox.nextTurn` before resending.
- [Historical topics contain participants selected under the previous policy] → Preserve their participant lists and derive wake permission from the stored asker and current recipient status on every attempt.
- [Existing tests assume idle roots qualify as peers] → Explicitly create running peers for successful escalation scenarios and retain idle fixtures for exclusion, permitted wake-ups, and deferred delivery. Use the existing harness's paused writes to exercise activity transitions during publication.

## Migration Plan

1. Update the `session-coordinator` delta requirements and coordinator Host behavior together. Replace the idle-peer follow-up expectation in `tools.test.ts` and cover the revised policy across durability, fallback, isolation, scope, handover, decision-result authority, inbox-queue receipt recovery, and recovery tests.
2. Verify the coordinator suite with explicit activity states, including coordinator moves before reuse and during publication, dynamic board access and `decide` results before and after retirement, saved decisions and deadline precedence, rejected question delivery, queued receipt repair without duplicate sends, repeated retries while idle and successful delivery after resumption. Regenerate and validate the shipped plugin and setup bundle through the existing repository workflow.
3. Deploy through the normal setup release. No stored data migration is required. Existing topics retain their participants, future delivery attempts use the stored asker and current agent status, and every dynamic board read checks the recipient's current authority and workspace membership.

**Rollback** — Restore the coordinator plugin behavior from the previous release through the normal version downgrade. The board schema and delivery records remain compatible. The previous release restores its broader peer selection and idle follow-up behavior, including for outstanding deliveries. It also reintroduces the risks of disclosing a question to a moved or retired coordinator through notices or dynamic context and reporting successful routing after rejected question delivery.
