# Design

## Context

The writer and supervisor use the turn number for two different purposes. `authenticateDecisions` rejects a reply from an earlier turn before checking revocation or the selected value. In `unsettledAsks`, historical coverage also requires the receipt turn to equal the answer turn. By contrast, the existing autonomy test constructs a turn-2 receipt directly. The current plan can mask the historical wait at that close, so the test passes without exercising the writer or proving the wait stays settled.

The repeated stop also has two sources. `evidenceStop` reconstructs unanswered amendment requests from the session journal. `writeWithholding` separately preserves a higher-priority hold for a different subject. In the reported incident the durable reason was `done`, while the repeated notice came from the journal. Deleting the withholding file would lose a legitimate stop and leave the cause of the repeated notice intact.

The supplied baseline for `decision-amendment.test.ts` is four failures in five cases. The later write, the revocation diagnostic, and both release cases fail. The skipped-answer control passes. This design uses that reported run. Builds and tests were outside the read-only drafting pass.

## Goals / Non-Goals

**Goals:**

- Let a real checkpoint record a still-outstanding human answer in the active goal epoch, including when no worker is alive to start another turn.
- Give the writer, supervisor, and close verifier consistent results for the same answer and checkpoint.
- Distinguish an obsolete request to amend an answer from a current plan that still needs a decision.

**Non-Goals:**

- Extending automatic host merges, assumption authority, owner-resume acknowledgments, or the pre-goal adoption exception.
- Changing block-review verdicts, withholding priority, checkpoint wire format, restart policy, or continuation budgets.

## Decisions

### D1 - Authenticate the first explicit amendment against the answer event

Resolve `askCallId` through the existing canonical call lookup, including its supported public-question-id alias. For a later-turn entry, require a dispatched ask in this session and goal, the latest matching `AskOutcome` of kind `answers`, and an outstanding answer for that question. An immediate tool result and a structured `user-question-reply` are both evidence. Validate the selected option, complete multi-selection, and custom text exactly as for a same-turn entry. A skipped item has no choice to authenticate.

Use the answer event as the start of the trust check. Establish its goal epoch from host-observed goal and session evidence and compare it with the current goal id, objective digest, and material-change counter. Include the live `goal/changed` path: a material edit can reach the host before a journal-only reader sees it. An edit followed by a revert still invalidates the reply. A normal resume, round increment, or cap-only edit preserves it. A later direct user message revokes it regardless of wording. A newer structured reply replaces the observation for its own call. A confirmed replacement ask prevents reuse of the superseded call.

A previous successful amendment for the same answer and question settles that observation. A later turn cannot submit it again as fresh authority. Preserve normal same-turn checkpoint replacement and retry after a failed write. A prior assumption for the question does not count as recording a subsequently received human answer. If the event identity or epoch cannot be established, keep the dependent action withheld and give the fresh-answer remedy.

This exception applies to an explicit checkpoint entry. `hostDecisionMerges` continues to require a reply received in the merge turn. Dropping every turn check would also allow an old receipt or a restarted host to supply a choice the current checkpoint never authenticated. A cross-turn amendment additionally requires the active goal and a reply the host observed arriving in its own turn: a journal-only, restored, or model-supplied answer cannot prove its epoch and is refused with the fresh-answer remedy, which is the one point harden's fresh-answer rule still governs. Because a live `goal/changed` edit advances the in-process material counter without a session event, the host records the epoch observed when the reply arrived and compares it before a later write. An observation the host cannot establish refuses the write.

### D2 - Distinguish historical coverage from permission to close now

For historical coverage, use a successful checkpoint written after the answer, verified against the observed checkpoint call and its returned digest. Match the canonical ask and individual question, including the existing full-identity keys for bounded records. For a human answer, require an `answered` entry. Compare the receipt with the answer's epoch and event ordering. The answer turn and the amendment turn can differ. The accepted amendment is also persisted beside the replaceable plan, keyed by the full ask and question identities and the observed answer, so a later checkpoint in the same turn neither erases historical coverage nor permits a second submission. The acceptance is written together with the staged plan before the final rename, but counts only when the checkpoint call returns success; a failed publish leaves an inert link, keeps the wait, and lets the same reply retry. A repeat write of the same answer never replaces an already confirmed link before its own publish succeeds. The journal is written from the answer identity captured when the checkpoint authenticated it, not re-read after the async plan write: an owner answer that arrives inside that window fails the call and records no acceptance, and an answer that changes during the final rename removes the published record and fails the call. A row whose `answerSeq` is not before its `callSeq`, or whose sequence matches the observed answer with a different digest, makes the journal unreadable. The journal is valid only when every row parses; a damaged row or a non-array `entries` field is unreadable, never partially readable. Its bound applies per turn, so a later turn's accepted answer is never blocked and no earlier distinct answer is evicted. A non-error checkpoint result without a published receipt matching its call and digest never replaces the last successful plan, so a failed independent publish keeps the dependent hold. An unreadable journal is not an absent one: it proves no acceptance, so a saved answered decision does not close, the dependent work keeps its wait, and a replay is refused until the journal recovers. This coverage prevents the same historical wait from reappearing after the amendment turn.

For permission to close, retain the current-plan freshness check in `latestCheckpointPlan` and the digest, epoch, later-message, and remedy checks in workflows. The receipt belongs to the turn that wrote it. Reading it in a later turn can establish that the old ask was settled, but cannot supply a fresh decision for a new plan. Check all outstanding question ids before releasing a multi-question call. One matching entry must not hide a skipped sibling or another pending ask.

### D3 - Retire only the wait that lost its evidence

On reconciliation, distinguish an outstanding usable answer, an authenticated amendment, and positive evidence that an answer has been revoked or made stale. Use that result in `unsettledAsks`, `refreshPendingAskHolds`, `remainingWait`, and `evidenceStop`, including owner-resume replay. Revocation is per question: a skipped or omitted sibling keeps its own wait, while a revoked answered question holds continuation only while the last successful plan still depends on it or a replacement ask is pending. A rejected write leaves the checkpoint unmodified. The reconciliation path can retire the obsolete amendment request without treating the rejected write as a decision or an acknowledgment.

Clear a durable `user_decision` hold and its in-memory suppression only when they identify that obsolete answer. Match the goal, ask subject or full identity key, and remaining questions. Re-evaluate the current bottleneck and all other waits before arming. If the current plan still depends on the decision, report that it needs a fresh answer. If a fresh independent plan satisfies the ordinary continuation rules, it can resume once. Record a bounded release reason without the answer text. An unknown legacy subject, a skipped or missing outcome, and a failed checkpoint provide no proof of obsolescence.

This also handles the incident with `done` on disk. The obsolete ask stops producing an amendment notice, and `done` continues to own the stop.

### D4 - Narrow the overlapping hardening change

`harden-goal-assumption-contract` applies its recording-turn rule to both implicit merges and model-supplied `answered` entries. This change supersedes that rule only for the first explicit amendment of an authenticated, outstanding human reply. Its restrictions on assumptions, direct-message revocation, replay of an already recorded answer, and restart without a fresh implicit reply still apply. The duplicate-ask guard should direct the caller to amend a usable outstanding reply. One reviewed re-ask remains available when the old choice has lost force and the decision still blocks work.

At spec review, compare both active deltas, particularly “Assumption merge into the checkpoint” and “Direct-message decision revocation.” Interpret the older “new turn needs a fresh answer” scenario as applying to implicit carry, previously recorded choices, and revoked evidence. When the deltas are eventually synchronized, preserve the explicit first-amendment exception in the combined text. The hardening change keeps its own outstanding full-gate and review tasks.

## Invariants

These six rules are the authority for the checkpoint/amendment path. A change that leaves a
probe below failing is not a fix.

### Recovery contract

A rejected publish has one recovery source: the `.rollback` record beside the turn file. It
carries the previous plan bytes (or null) and, when the call replaced the journal, the previous
confirmed journal bytes (or null; the field is absent when the call never touched the journal).
Recovery restores both before the first amendment check that reads the journal and before any
comparison or cleanup. A current record that cannot be read or parsed keeps the rollback copy and
fails the call retryably, and so does a readable record that is neither the confirmed result nor
the saved predecessor while the copy carries the only confirmed predecessor. The copy is deleted
only after the current record is confirmed from its full receipt content and a matching successful
result, or equals the saved predecessor, or after the predecessor record and journal are restored.
A receipt that claims the saved predecessor's call id is accepted only on exact byte equality with
it, never by a field subset or a digest that omits stored plan fields. Confirmed journal bytes are
never kept only in memory.

### Hold invariant

An absent checkpoint receipt is `ENOENT`; a read error is not absence. Every receipt and hold read
distinguishes the two, and reads the receipt of a known turn at its exact path so a directory
listing error cannot hide it. A read error keeps the existing hold (an unreadable last plan, an
unpublished decision set) until a successful read or a new independent plan replaces the record.

### Answer validity

Before a checkpoint returns success, each accepted answer is re-checked end to end: the same
observed event sequence and digest, no direct user message after that event, and the same material
goal epoch. On loss the call restores the previous plan and confirmed journal and fails with the
retry remedy. The workflows close compares the revocation order with the accepted answer event
(pinned by the receipt's `answerSeq`), not only with the checkpoint result order.

### Question identity

When a receipt carries `decisionKeys`, a coverage check matches the full ask-call and question key
pair and never the stored display strings. Display-id or text matching is reserved for legacy
receipts without keys, and the close passes keys only when the receipt carries the field. The same
identity rule binds a partial re-ask to the original pack: a repeated question must match the
original by id, normalized text, and option set together, or it is a new ask and never a
replacement that can settle the original's hold.

### Re-ask overlap

A re-ask, single question or whole group, is refused when any requested question overlaps an open
confirmed replacement in the replacement chain rooted at the original call, even when the new ask
matches the original group exactly.

### Human-answer proof

A human answer counts only through an `answered` decision bound to the same observed answer event.
An `assumed` receipt never blocks the later explicit `answered` record for that question, and an
`answered` key that pins a different event does not cover the current one. Coverage is per (ask
call, question): an explicit entry for one answer does not exclude the host merge of the remaining
confirmed answers of the same call. A fresh reply to an ask the current goal's journal records is
merged under the same turn, revocation, and replacement checks even when a direct user-goal turn
dispatched it outside the decision guard.

## Risks / Trade-offs

- [Old evidence authorizes new work] Keep the answer event, historical coverage, and current close as distinct checks. Test a valid first amendment followed by an attempted replay in another turn.
- [An objective edit is missed] Exercise both the live goal-change hook and journal replay, including edit-and-revert. Never assign an old answer the epoch first observed at checkpoint write.
- [One release clears a different stop] Exercise two questions, a pending re-ask, a still-dependent plan, and a higher-priority `done` hold. Check the recorded reason as well as the resume count.
- [Restart or incomplete history] Reconstruct only what the host can authenticate. A missing or corrupt receipt cannot settle a wait or authorize dependent work.

## Risk posture

- **Fail closed on unreadable evidence.** A damaged journal row, a non-array `entries` field, an unreadable review, or a missing published receipt keeps the hold and refuses the close; an owner `/goal resume` acknowledgment remains a separate, explicitly evidenced path.
- **No stale authority.** The journal binds an acceptance to the answer event authenticated at the call, fails the call when the answer changes during the plan write, and an earlier receipt cannot settle a later answer.
- **Bounded growth without eviction.** One entry per distinct (ask, question) is required for replay refusal; the per-turn bound refuses an anomalous burst but never evicts an earlier accepted answer, so a later turn's answer stays recordable.
- **Adoption.** Existing holds reconcile from the session journal and receipts; rollback to the previous plugin can reintroduce the later-turn refusal.
- **Trust boundary.** The host owns the journal and checkpoint records, and the workspace can edit them: a row counts only when its sequence precedes the confirmed call, its digest matches the observed answer, and its checkpoint call returned success. A workspace-local edit can only fail closed (hold or replay refusal), never widen authority; the owner `/goal resume` acknowledgment stays a separate authenticated path. The confirmed checkpoint result records the accepted journal digest, so restoring an older journal copy fails the marker check. The receipt digest covers the decision keys enriched with the observed answer sequence/digest, so a receipt proves the exact question+answer pair it accepted.
- **Delta sync and P1 budget.** Merge the fix-goal delta into the harden delta in this order: the fix-goal scenarios first, then the harden kept scenarios; no merged scenario relaxes a fail-closed rule. The P1 budget covers wording, fixture, and ordering fixes only; it never changes an acceptance, journal, or close decision.

## Migration Plan

Reconcile existing holds on the next normal host evaluation using the existing session journal, goal state, and checkpoint receipts. No bulk rewrite or deletion of session state is required. Rollback uses the previous plugin and its matching generated setup copy. That version can exhibit the original later-turn refusal.
