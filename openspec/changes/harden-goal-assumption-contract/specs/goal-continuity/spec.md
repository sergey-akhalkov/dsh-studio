# Spec Delta

## MODIFIED Requirements

### Requirement: Question review evidence and verdict

The review SHALL treat the call's JSON-normalized arguments as the question subject and SHALL include
it with the same bounded, redacted evidence the block review uses. The verdict SHALL be `not-blocker`
when the agent can answer or proceed itself, and `blocker` only when the answer needs knowledge or
authority only the user has. An operational classification SHALL carry the declared default,
`reversible: true`, and a `resource`: `workspace` for a reversible means inside the agent's own
workspace, or `granted` for a reversible restore-after change to a user-owned resource a dated
structured grant covers. The `granted` classification SHALL be confirmed by the host only against a
`grants.json` entry whose `question` equals the dispatched `questions[0].question`, whose `option`
equals the recommended label, and whose `resource` is a whole token in the question; `action` is a
required description and SHALL NOT widen it. A prose grant is not evidence. A
user-performed physical action, an irreversible environment change, a product decision, a credential,
and a publication are `user-only`. A denial SHALL name one concrete next action the agent can take
now.

#### Scenario: Bounded redacted subject

- **WHEN** the call carries several long questions and options
- **THEN** the subject is bounded and redacted before it leaves the process

#### Scenario: Discoverable answer

- **WHEN** the objective, the workspace instructions, a structured grant, or the recorded tool results already decide the question
- **THEN** the verdict is `not-blocker` and the next action is to act on that answer

#### Scenario: Scope-reduction question

- **WHEN** the question proposes to shrink the objective because the work is difficult, unstable, or slow
- **THEN** the verdict is `not-blocker` and the next action continues the full objective

#### Scenario: Workspace operational choice

- **WHEN** the question declares a reversible means inside the agent's workspace as its default
- **THEN** the classification is `operational` with `resource: workspace` and the default

#### Scenario: Grant-covered reversible fixture is operational

- **WHEN** the question declares a reversible restore-after fixture and a `grants.json` entry dated
  with a `question` and recommended `option` that both match it exactly and a `resource` that appears
  as a whole token in the question
- **THEN** the classification is `blocker` with `classification.kind: operational`, `resource: granted`,
  the declared default, and `reversible: true`

#### Scenario: Prose grant is not evidence

- **WHEN** the only permission for the action is a dated sentence in `AGENTS.md`
- **THEN** the host does not confirm a `granted` assumption and the pending withholding stays

#### Scenario: Partial structured grant is not evidence

- **WHEN** the structured grant names the resource but a different recommended option or question
- **THEN** the host does not confirm the assumption and the pending withholding stays

#### Scenario: User-performed physical action stays user-only

- **WHEN** the answer needs the user to restart an application, attach hardware, press a control, or
  make an irreversible environment change
- **THEN** the classification is `user-only` and no default is recorded

### Requirement: Assumption policy

The plugin SHALL support `assumptionPolicy: operational | reversible` with one eligibility rule used
by every consumer: `resource: workspace` is admissible under either policy, `resource: granted` only
under `reversible` with a covering structured grant from `grants.json`, and `user-only` never. A prose
grant SHALL NOT make `resource: granted` admissible. An invalid value MUST fail plugin load; with
`defaultOnPending: false` no assumption is recorded. The setup SHALL ship `reversible`; the plugin
default SHALL be `operational`.

#### Scenario: Workspace default under both policies

- **WHEN** the review records `operational` with `resource: workspace`, `reversible: true`, and a
  declared default
- **THEN** the pending result is assumption-eligible under both `operational` and `reversible`

#### Scenario: Granted default only under reversible

- **WHEN** the review records `operational` with `resource: granted` and a covering structured grant
- **THEN** the pending result is assumption-eligible under `reversible` and not under `operational`

#### Scenario: Prose grant is not a covering grant

- **WHEN** the only source is a dated prose grant in `AGENTS.md`
- **THEN** `resource: granted` is not admissible under either policy

#### Scenario: The policies differ observably

- **WHEN** the identical structured-grant question is asked under `operational` and under `reversible`
- **THEN** the first keeps the pending withholding and the second records the assumption

#### Scenario: Irreversible classes never take a default

- **WHEN** the default action is destructive, irreversible, a credential, a publication, a product
  decision, or a user-performed physical action
- **THEN** no assumption record is written under either policy

#### Scenario: Master switch is off

- **WHEN** `defaultOnPending` is false
- **THEN** no assumption is recorded and the contract renders the `timeout: -1` route

#### Scenario: Invalid policy fails load

- **WHEN** `assumptionPolicy` is unknown or mistyped
- **THEN** plugin load fails with a field diagnostic

### Requirement: Assumption grant revalidation

Before confirming a `resource: granted` assumption, the supervisor SHALL re-read
`.dsh/goal-continuity/grants.json` and confirm the same dated entry still names the same `question`,
recommended `option`, and `resource` token that the review matched. A grant withdrawn or changed
during the timed wait keeps the withholding, even when the review digest still matches. Prose grants
and verb lists SHALL NOT participate in the confirmation.

#### Scenario: Grant withdrawn during the wait

- **WHEN** the owner removes the grant after the review and before the ask returns `pending`
- **THEN** no assumption is confirmed and the pending withholding stays

#### Scenario: Grant scope changed during the wait

- **WHEN** the entry no longer names the same question, recommended option, or resource token at
  confirmation time
- **THEN** no assumption is confirmed and a fresh review is required

#### Scenario: Unchanged grant confirms

- **WHEN** the same dated structured grant still matches the question, option, and resource token at
  confirmation time
- **THEN** the assumption is confirmed

### Requirement: Assumption trust across resume and restart

The trust SHALL survive an ordinary resume or round increment and SHALL be invalidated by a goal
edit, pause, clear, completion, or any direct user message after the assumption is recorded. There is
no status-query exception: a message that asks for status is a direct message. After a restart the
gate SHALL re-review the restored ask once, charge the per-goal bound, and restore trust only on
success; the cached file alone MUST NOT. A restored ask whose assumption was recorded under an
earlier material epoch SHALL NOT be re-reviewed into the new epoch: the record is left at its original
epoch and the fresh-decision wait stays. A failed or unavailable review keeps the withholding. A fresh
answer SHALL be a new `user-question-reply` to the ask call or the immediate `tool/result` answer for a
newly dispatched call; both are checked for the call, turn, and epoch.

#### Scenario: Ordinary resume preserves trust

- **WHEN** an assumption is recorded on a disarmed goal and a normal resume advances the revision
- **THEN** the final checkpoint merges the assumption without a new question

#### Scenario: Material change invalidates trust

- **WHEN** the goal is edited, paused, cleared, completed, or a direct message changes the objective
- **THEN** the assumption no longer releases dependent work

#### Scenario: Status message invalidates trust

- **WHEN** a direct user message asks for status after the assumption is recorded
- **THEN** the assumption no longer releases dependent work and the pending withholding stays

#### Scenario: New turn requires a fresh answer

- **WHEN** the assumption was recorded and a direct user message precedes or ends the turn without a
  matching `user-question-reply` for the ask
- **THEN** the first new `user-question-reply` event received in the current turn, or the immediate
  `tool/result` answer for a newly dispatched call, releases the dependent lane; an answer already
  recorded in an earlier turn is not reused, and the duplicate-ask guard allows one fresh ask when the
  original question is settled

#### Scenario: Restart re-establishes trust

- **WHEN** the process restarts after an assumption write and before the first checkpoint merge
- **THEN** the gate runs one fresh review for the restored ask, charges the bound, and does not
  redispatch the question

#### Scenario: Restart review unavailable withholds

- **WHEN** the restart re-review is unavailable or denies
- **THEN** the pending withholding stays and the dependent work waits

#### Scenario: Restart after a revocation withholds

- **WHEN** an assumption is recorded, a direct user message revokes it, and the process restarts
  before the checkpoint
- **THEN** the fresh review does not restore trust and the dependent lane waits for a new reply

#### Scenario: Restart after an objective edit does not restore trust

- **WHEN** an assumption was recorded under epoch 0, the objective is edited, and the process restarts
- **THEN** the gate charges no re-review, leaves the record at epoch 0, and the fresh-decision wait stays

### Requirement: Assumption merge into the checkpoint

The `work_checkpoint` tool SHALL merge a host assumption for a pending ask into `decisions` as an
`assumed` entry when the model supplied none, after the same check. The automatic merge SHALL apply
the confirmed-replacement check in every branch: an answer to a call replaced by a confirmed re-ask
is never merged, and only the current call is eligible. A model-supplied `assumed` entry
SHALL require the same trusted host assumption; a human `answered` entry is accepted alone. The same turn, epoch, and revocation check
SHALL apply to a model-supplied `answered` decision in the `work_checkpoint` call, not only to the
host merge. A reply event SHALL be merged in the turn it is received for a still-open ask; an answer
already merged in an earlier turn is not carried, and the dependent lane waits for a new reply event.
A decision recorded in an earlier turn SHALL NOT be reused by the supervisor's read path; only a new
`user-question-reply` event received in the current turn is a fresh answer. A fresh reply to the
original open ask SHALL be merged in that turn even when its review recorded no assumption (for
example a user-only question), under the same call, turn, and revocation checks. The one exception
is the first explicit later-turn amendment of an outstanding human reply: the checkpoint MAY record
that exact reply in a later turn of the same epoch only when the host observed the reply event in the
turn it arrived, the answer is not already recorded, and the epoch is unchanged. A journal-only,
restored, or model-supplied answer the host did not observe arrive SHALL be refused. The supervisor
and the close gate SHALL read the authenticated decisions persisted by the successful checkpoint
record, not only the call arguments.

#### Scenario: Model-supplied assumed needs host trust

- **WHEN** the model supplies an `assumed` entry and no matching trusted host assumption exists
- **THEN** the entry is rejected and the dependent work stays withheld

#### Scenario: Contradictory answer changes the next route

- **WHEN** the user selects another option after the default was assumed and the fixture already restored
- **THEN** the next round applies the selected route as a new action, not a repeat, and the checkpoint
  records both the answered decision and the correction

#### Scenario: Host assumption is merged

- **WHEN** a checkpoint names a `user_decision` bottleneck whose pending ask has an authenticated host
  assumption and the model supplied no decision for it
- **THEN** the record stores the assumption as an `assumed` decision and the digest covers it

#### Scenario: Original open ask answer is merged

- **WHEN** a checkpoint runs in the turn a human reply answers the original open ask and its review
  recorded no assumption
- **THEN** the answered decision is merged into the checkpoint under the same call, turn, and
  revocation checks

#### Scenario: Replaced call answer is not merged

- **WHEN** a confirmed re-ask replaced the earlier call, the successor is still pending, and the
  predecessor receives a reply in the current turn
- **THEN** the host merge adds no decision for the predecessor and only the current call is eligible

#### Scenario: Model entry wins

- **WHEN** the model supplies an authenticated `assumed` or `answered` decision for the same ask
- **THEN** the tool keeps the model's entry and the host record does not override it

#### Scenario: Persisted decision is read without a model entry

- **WHEN** the host persists a merged `assumed` or `answered` decision and the model supplied none
- **THEN** the supervisor and the close gate read the persisted decision and do not withhold

#### Scenario: Late answer supersedes

- **WHEN** the user answers a pending ask in the same turn that recorded the ask
- **THEN** the checkpoint records the actual answer form, the assumption is marked superseded, and it
  never appears as a human answer

#### Scenario: Late answer across a turn boundary is not carried

- **WHEN** the user answered in the turn that recorded the ask and the next turn starts without a new
  reply event
- **THEN** the checkpoint carries no carried answer and the dependent lane waits for a new reply
  event

#### Scenario: First reply in a later turn is accepted

- **WHEN** the question is still open and the first `user-question-reply` (or the ask's immediate
  `tool/result` answer) arrives in a later turn
- **THEN** it is accepted in the turn it is received and releases the dependent lane

#### Scenario: Contradictory answer reverses the reversible part

- **WHEN** the late answer selects another option
- **THEN** the next round reverses the reversible part and records the answered decision

#### Scenario: Model-supplied old answer is rejected

- **WHEN** the `work_checkpoint` call supplies an `answered` decision for an ask recorded in an earlier
  turn and no matching fresh reply exists
- **THEN** the entry is rejected and the dependent lane stays withheld; the only exception is the first
  explicit amendment of the reply the host observed when it arrived in the same epoch

#### Scenario: Bare explicit amendment is rejected

- **WHEN** the checkpoint supplies an `answered` decision for a reply present only in a restored or
  seeded history and the host did not observe it arrive
- **THEN** the entry is rejected and the lane waits for a fresh answer

#### Scenario: Recorded answer is not reused

- **WHEN** turn 1 records an answered decision, turn 2 ends without a new `user-question-reply`, and the
  supervisor reads the previous checkpoint plan
- **THEN** the previous answer does not release the lane and the pending withholding stays

#### Scenario: Inadmissible ask is not merged

- **WHEN** the pending ask has no reversible default, an inadmissible resource, or no authenticated host
  assumption
- **THEN** the checkpoint carries no merged decision and the pending withholding stays

#### Scenario: A replaced plan keeps the first amendment

- **WHEN** a checkpoint accepted a cross-turn amendment and a later checkpoint in the same turn replaces the turn file without decisions
- **THEN** the accepted answer still settles the historical wait and a later turn cannot submit it again as fresh authority

#### Scenario: An unpublished checkpoint records no acceptance

- **WHEN** the checkpoint record fails to publish after the amendment was authenticated
- **THEN** no acceptance is recorded, the dependent work stays withheld, and the same reply can be retried

#### Scenario: An answer arriving during the write fails the call

- **WHEN** the owner answers a question again while the checkpoint's plan is being written
- **THEN** the call records no acceptance for either stale identity, fails with the retry remedy, and the journal keeps only the authenticated answer

#### Scenario: An answer arriving during the final publish fails the call

- **WHEN** the owner changes the answer while the final record rename runs
- **THEN** the published record is removed, the call fails with the retry remedy, and no acceptance for the earlier choice remains

#### Scenario: A rolled-back repeat restores the previous record

- **WHEN** the same turn already saved a confirmed checkpoint and a repeat publish rolls back after the answer changes
- **THEN** the previous confirmed record is restored atomically; only a rollback with no predecessor leaves no record

#### Scenario: A failed predecessor read aborts

- **WHEN** reading the previous record fails for any reason other than absence
- **THEN** the checkpoint is not written or published, and the failure names the retry remedy

#### Scenario: A failed restore keeps the rollback copy

- **WHEN** the rollback restore itself fails
- **THEN** the predecessor stays in the rollback copy, the rejected plan is not treated as confirmed, and the next call recovers the predecessor before publishing; the close holds meanwhile

#### Scenario: An answer during the publish cleanup fails the call

- **WHEN** the owner changes the answer while the successful publish is deleting its rollback copy
- **THEN** the checkpoint fails with the retry remedy and the previous confirmed record is restored (or the rollback copy is kept)

#### Scenario: A restored older journal copy cannot replay

- **WHEN** a byte-perfect older `amendments.json` is restored after an accepted answer was confirmed
- **THEN** the journal health fails against the digest pinned in the confirmed result, the replay is refused, and the close holds until recovery

#### Scenario: A receipt names the accepted answer

- **WHEN** a checkpoint records an answered decision
- **THEN** its digest-signed decision key carries the question identity and the observed answer sequence/digest, and historical coverage requires that exact pair

#### Scenario: An answer after the call registration is not accepted

- **WHEN** the observed answer sequence is not before the checkpoint call sequence
- **THEN** no journal row is written, the call fails with the retry remedy, and the close is not released

#### Scenario: A failed independent publish keeps the dependency

- **WHEN** a dependent plan stands and a later independent plan fails its final publish without an authenticated decision
- **THEN** the failed call replaces no last successful plan and the dependent hold stays

#### Scenario: A failed repeat keeps the earlier confirmation

- **WHEN** a checkpoint already recorded the answer successfully and a repeat write of the same answer fails to publish
- **THEN** the earlier confirmation stays, the close still sees the acceptance, and the same answer stays refused as a replay

#### Scenario: An unreadable acceptance journal keeps the wait

- **WHEN** the accepted-amendment journal exists but cannot be read, including a damaged row or a non-array `entries` field
- **THEN** the answer is not treated as settled even when a saved checkpoint carries it, the dependent work stays withheld, the close refuses, and a replay is refused until the journal recovers

#### Scenario: A row whose sequence contradicts the answer is unreadable

- **WHEN** a journal row's `answerSeq` is not before its `callSeq`, or its sequence matches the current answer while its digest names an older one
- **THEN** the journal is unreadable to the supervisor and the close, and the hold and close refusal stay

#### Scenario: A later turn records the next accepted answer

- **WHEN** the journal already holds the per-turn bound of earlier accepted answers and a new turn accepts another
- **THEN** the new acceptance is recorded and no earlier distinct answer is evicted

#### Scenario: An answer to a superseded call is refused

- **WHEN** a confirmed re-ask replaced an earlier ask call and a later checkpoint names that predecessor
- **THEN** the amendment is refused and only the current replacement call may record the decision

#### Scenario: The automatic merge applies the replacement check

- **WHEN** a reply to the replaced call arrives in the current turn and the model supplies no decision
- **THEN** the host merge adds no decision for the replaced call; only the current replacement call is eligible

#### Scenario: A later-turn amendment needs an active goal

- **WHEN** a checkpoint names an answer received in an earlier turn while no goal is active
- **THEN** the entry is refused and no decision is recorded

#### Scenario: First explicit amendment in a later turn

- **WHEN** a human selects an option in turn N, the host observed that reply when it arrived, the turn closes without recording it, and a later `continue` checkpoint explicitly names the same outstanding ask and question with the actual choice in the same epoch
- **THEN** the goal stays withheld before the amendment, the writer records the authenticated `answered` decision in the later turn, and its receipt satisfies that decision at close
- **AND** if all other conditions permit continuation, the goal resumes once without a new ask, worker, or owner resume, and later closes do not recreate the settled wait
- **AND** a journal-only, restored, or model-supplied answer the host did not observe arrive is refused with the fresh-answer remedy

#### Scenario: Exact answer and question identity

- **WHEN** the actual reply contains multiple selections or custom text, or the dispatched ask contains several questions
- **THEN** the later entry must match the complete selection and custom text for its identified question, and settling it leaves each outstanding sibling question open

#### Scenario: Evidence that cannot authenticate an amendment

- **WHEN** the claimed question was denied before dispatch, has no matching answer, returned `pending`, was skipped without custom text, belongs to a previous goal, or was not observed by the host when the reply arrived
- **THEN** the later entry is refused, no `answered` decision is recorded, and the claim cannot release dependent work

#### Scenario: A failed write can be retried

- **WHEN** the first amendment fails to persist and the same human reply remains current
- **THEN** the failed attempt gives no coverage and a successful retry can record the reply

### Requirement: Evidence stops automatic continuation

A fresh plan that declares `outcome: done` MUST stop and write a done withholding. A plan that names
a `user_decision` bottleneck MUST stop when the decision is unresolved or pending; an `answered` or
eligible `assumed` decision MUST continue only while it is current for the pending ask and no direct
user message has revoked it. A current-format `assumed` decision additionally needs its readable,
authentic question review; only a pre-v2 record's explicit legacy marker may keep a receipt-only
fallback. The workflows close MUST apply the same per-decision check to every assumed decision in the
saved checkpoint. Any direct user message after the assumption revokes it; there is no
status-query exception. A pending ask with no outcome MUST write a pending-decision withholding and
start no round. A user-aborted goal round and a terminal end reason keep their own record. The phase
MUST NOT change.

#### Scenario: Terminal end reason keeps its own stop

- **WHEN** a turn with a stopping plan ends at the token limit, an agent error, or a final hook cause
- **THEN** the terminal policy delivers the single notice and record, no evidence notice is added, and the plan still counts as recorded evidence for the next settled round

#### Scenario: Done plan stops an armed goal

- **WHEN** a goal round leaves the goal active and armed and the latest fresh plan declares `outcome: done`
- **THEN** the supervisor disarms the goal, writes the done withholding, records one notice, and leaves the phase active

#### Scenario: Done plan withholds a disarmed resume

- **WHEN** the goal is active and disarmed and the latest fresh plan declares `outcome: done`
- **THEN** the supervisor does not resume the goal, writes the withholding, and records one notice naming the plan

#### Scenario: User-decision bottleneck stops continuation

- **WHEN** the latest fresh plan declares `outcome: continue`, names a `user_decision` bottleneck, and has no answered or eligible assumed outcome
- **THEN** the supervisor disarms an armed goal or resumes nothing, writes the withholding, and records one notice naming the bottleneck and the plan's next action

#### Scenario: Assumed default continues

- **WHEN** the latest fresh plan names a `user_decision` bottleneck and carries an eligible `assumed` decision authenticated by its ask call and declared default, with no direct user message since the assumption
- **THEN** the supervisor continues, the notice names the assumed option, and no second question is asked

#### Scenario: Assumption continuation with no user message

- **WHEN** the assumption is current, the turn ends without a direct user message, and the next
  autonomous round starts
- **THEN** the next round proceeds on the assumption and its checkpoint merges the assumed decision

#### Scenario: Revoked assumption withholds the next round

- **WHEN** any direct user message follows the assumption and the plan still names that decision
- **THEN** the supervisor writes the pending-decision withholding and starts no next goal round

#### Scenario: Status message revokes the assumption

- **WHEN** the direct user message asks for status after the assumption is recorded
- **THEN** the assumption no longer authorizes the next round and the withholding applies

#### Scenario: Host assumption continues without a plan entry

- **WHEN** a timed ask returned `pending`, an authenticated, unrevoked host assumption covers its declared default, and no direct user message has intervened before any checkpoint carries it
- **THEN** the supervisor starts the next round, writes no pending-decision withholding, and the next checkpoint merges the assumption

#### Scenario: Pending ask without an assumption withholds the round

- **WHEN** a timed ask returned `pending`, its default is not assumption-eligible, and no outcome is recorded
- **THEN** the supervisor writes the pending-decision withholding and starts no next goal round

#### Scenario: Independent lane continues while the decision waits

- **WHEN** a pending decision blocks one lane and another lead-owned lane is runnable in the current turn
- **THEN** the current turn works the independent lane, its checkpoint marks the dependent lane `blocked`, and only the next autonomous round waits

#### Scenario: Independent work closes withheld

- **WHEN** the checkpoint names the unassumable `user_decision` and records the independent work
- **THEN** the close is refused with the visible UNCHECKED notice after the gate bound and no next goal
  round starts

#### Scenario: Persisted late answer is read

- **WHEN** a late answer from the same turn is persisted into the checkpoint record without a model-supplied decision
- **THEN** the supervisor reads the persisted decision, releases the withholding, and starts the next round

#### Scenario: Pending ask withholds

- **WHEN** a timed ask returned `pending` and no outcome is recorded
- **THEN** the supervisor writes the pending-decision withholding and starts no next round

#### Scenario: Unreadable evidence keeps the hold

- **WHEN** an assumed decision's question review, or an accepted-amendment journal that authenticates
  a saved answered decision, exists but cannot be read
- **THEN** the supervisor keeps the hold and the close refuses the saved checkpoint even though it
  carries the answer

#### Scenario: A current-format assumed decision needs its review

- **WHEN** a saved checkpoint's assumed decision has no readable question-review record
- **THEN** the supervisor keeps the pending-decision hold and the close refuses
- **AND** only the explicitly supported pre-v2 (version 1) marker with a confirmed old-format result
  keeps the receipt-only fallback; an unknown version or an ambiguous record without that provenance
  needs verified review evidence or a new checkpoint

#### Scenario: Resumable plan stops nothing

- **WHEN** the latest fresh plan declares `outcome: continue` with a worker-start or lead-action bottleneck
- **THEN** the plan stops nothing, an armed goal keeps running, and a disarmed goal is resumed

### Requirement: Checkpoint goal epoch

A checkpoint containing an assumed or answered decision SHALL carry the goal epoch (goal id, objective
digest, and the material-change counter) when a goal exists; a genuine answered decision recorded
before the first goal carries none and is not carried into the adopted goal's epoch. Any objective
edit after the write, including a revert, or a direct-message revocation after the write SHALL make
the decision stale and the close MUST refuse until an amended checkpoint; an ordinary resume, round
increment, or round-cap extension preserves the epoch. A saved receipt settles an answered reply only
when the checkpoint's write order follows that reply's event; an earlier write cannot settle a later
answer. The workflows verifier SHALL receive the
current epoch through `checkpointOptions` and the sequence number of the last direct user message;
an answered checkpoint written before that sequence, including one with no goal epoch, MUST refuse
the close until an amended checkpoint.

#### Scenario: Goal edit after the merge refuses the close

- **WHEN** a checkpoint with an assumed or answered decision is written and the objective is edited
  before the close
- **THEN** the close refuses the stale decision and requires an amended checkpoint

#### Scenario: Edit and revert before close refuses

- **WHEN** the objective changes from A to B and back to A before the close
- **THEN** the advanced material counter makes the checkpoint stale and the close requires an amended
  checkpoint

#### Scenario: An earlier receipt does not settle a later answer

- **WHEN** one ask receives a later reply after a saved checkpoint and the close reads only that earlier receipt
- **THEN** the close requires a checkpoint written after the later reply before it releases the lane

#### Scenario: A reply to one sibling does not close the set

- **WHEN** the sent ask named two questions and the reply answered only one, even if a checkpoint records that answer
- **THEN** the close keeps the unanswered question open and does not release the dependent lane

#### Scenario: A pending ask blocks the close

- **WHEN** a timed ask of the current goal is still pending and a checkpoint requests the close
- **THEN** the close refuses until the question is answered or an amended checkpoint records it

#### Scenario: A done plan has no live dependency

- **WHEN** the latest confirmed checkpoint declares `done`
- **THEN** the close does not inherit the previous plan's `user_decision` dependency

#### Scenario: Only selected questions are answered

- **WHEN** a reply carries an empty selection for a sibling
- **THEN** that sibling is not counted as answered, and its hold stays until a confirmed answer

#### Scenario: A receipt of another answer gives no coverage

- **WHEN** a confirmed receipt names the question but not the reply's observed answer sequence/digest
- **THEN** the close treats the question as uncovered and holds, while a receipt naming exactly that pair settles only that question

#### Scenario: A confirmed receipt that cannot be read refuses the close

- **WHEN** a previously confirmed receipt of the current turn exists but its read fails
- **THEN** the close refuses with the unreadable receipt named, instead of counting an unverifiable plan; a missing receipt still defers to the step evidence

#### Scenario: A pending ask covered by an active assumption does not block

- **WHEN** a timed ask is still pending but the supervisor reports no held question for it because a re-verified assumed decision covers it
- **THEN** the close does not demand an answer for that ask; only an ask the supervisor still holds keeps the close blocked

#### Scenario: A revoked answer with no live dependency closes

- **WHEN** a direct message revokes an answer and the last plan no longer names its question
- **THEN** the done close does not re-demand an amendment for the revoked answer

#### Scenario: Ordinary resume preserves the epoch

- **WHEN** the goal is resumed, its round count increments, or its round cap is extended
- **THEN** the checkpoint's epoch still matches and the decision authorizes the close

#### Scenario: Amended checkpoint passes

- **WHEN** a new checkpoint is written after the objective edit
- **THEN** it carries the new epoch and its decision can authorize the close

#### Scenario: Goal-less adoption needs no epoch

- **WHEN** a continue checkpoint is written before any goal exists to enable adoption
- **THEN** it carries no epoch and is still a successful adoption checkpoint

#### Scenario: Assumed decision without an epoch is rejected

- **WHEN** a checkpoint carries an assumed decision but no goal epoch
- **THEN** the tool rejects it at write time

#### Scenario: Answered decision epoch is checked

- **WHEN** an answered decision was written with epoch 1 and the current epoch is 2 before the close
- **THEN** the close refuses and requires an amended checkpoint

#### Scenario: Answered decision without an epoch before the first goal

- **WHEN** a genuine answered decision is recorded before any goal exists and the checkpoint has no
  epoch
- **THEN** the checkpoint is accepted for that first turn, and the answer is not carried into the
  adopted goal's epoch

#### Scenario: Pre-goal answered revocation refuses the close

- **WHEN** a pre-goal answered checkpoint is written and a later direct user message revokes the
  choice before the close
- **THEN** the close refuses and requires an amended checkpoint

#### Scenario: Revocation after the write refuses the close

- **WHEN** a direct user message revokes the answered decision after the checkpoint write and before
  the close
- **THEN** the close refuses and requires an amended checkpoint

#### Scenario: Close revalidates every assumed decision

- **WHEN** the saved checkpoint carries several assumed decisions and any one of their grants is
  withdrawn or changed, even when the bottleneck names another one
- **THEN** the close refuses and requires an amended checkpoint with a fresh decision

### Requirement: Duplicate decision ask guard

The plugin SHALL record the provisional decision when an agent-initiated turn question is dispatched,
keyed by the normalized question subject plus the current bottleneck id, before any outcome exists.
It SHALL deny a second ask for the same subject while the original question is open, including a new
round, a notification-driven turn, or a restart, and allow a different subject. It SHALL allow one
fresh ask after the original question is settled and its answer is no longer usable, or after a reply
skipped that question without a choice; the fresh ask binds a new call id and its reply is the fresh
answer. A review-denied question records no assumption
and names the next action. A direct turn is not gated. An ask made before any goal exists is outside
the guard until the first adoption; the replay records that limit.

#### Scenario: Second ask after timeout is denied

- **WHEN** the first ask for decision `stand-mode-context` returned `pending` and no outcome is recorded
- **THEN** a second ask for that decision is denied

#### Scenario: New goal round is still gated

- **WHEN** the next goal round starts before a checkpoint and repeats the decision while the original
  question is open
- **THEN** the ask is denied

#### Scenario: Notification-driven turn is gated

- **WHEN** a subagent settlement or a loop-guard notice starts a turn that repeats the decision while
  the original question is open
- **THEN** the ask is denied

#### Scenario: Pre-goal ask is unguarded

- **WHEN** the question is asked before any goal was adopted
- **THEN** the guard records no reservation and the replay asserts this documented limit

#### Scenario: Restart keeps the pending decision

- **WHEN** the process restarts before the outcome is recorded
- **THEN** the pending decision survives and the duplicate is denied

#### Scenario: A different decision is allowed

- **WHEN** the current decision differs from the one already asked
- **THEN** the new question is allowed

#### Scenario: Review-denied question records no assumption

- **WHEN** the question review denies an operational question and no timed ask ran
- **THEN** the reservation is released, no assumption is recorded, and the denial names the next action

#### Scenario: Two call ids for one subject are denied

- **WHEN** the same normalized question is asked twice with different call ids while the first is open
- **THEN** the second ask is denied

#### Scenario: Re-ask after a closed question is allowed

- **WHEN** the original question is settled, its answer is no longer usable, and the decision still
  blocks the lane
- **THEN** one fresh ask for the same subject with a new call id is allowed and its reply releases the
  lane

#### Scenario: Re-ask after a skipped question

- **WHEN** a reply answered one sibling and skipped another question in the same ask
- **THEN** one fresh ask for the skipped question is allowed and its reply releases that question; a
  fresh ask that repeats the answered question is denied

#### Scenario: A partial re-ask replaces only its question

- **WHEN** a fresh ask repeats one question of an original call and the original call still holds
  another answered question
- **THEN** the replacement covers only the repeated question, and the original call may still record
  its other answer; the close merges confirmations per question from both calls

#### Scenario: The skipped question's original hold clears

- **WHEN** the fresh ask for the skipped question is answered and a checkpoint records that answer
- **THEN** the original call's hold for that question clears and the other answered questions keep their coverage

#### Scenario: Restart re-ask after an unrecorded answer

- **WHEN** a restart leaves the guard pending although the journal holds the final answer and this
  process has no live observation of that reply
- **THEN** one fresh ask is allowed; a live process still amends the reply instead

#### Scenario: Re-ask supersedes the earlier call

- **WHEN** the fresh ask is dispatched for a decision whose earlier call is settled
- **THEN** the new call supersedes the earlier call for that decision, the close and supervisor read
  the newest authenticated answer as current, and the earlier answer is recorded as superseded

#### Scenario: A re-ask that needs a fresh human answer is not assumed

- **WHEN** the fresh ask returns `pending` and its purpose is a fresh human answer
- **THEN** no automatic assumption is recorded, the withholding stays, and a later human reply to the
  new call releases it

#### Scenario: Direct turn is not gated

- **WHEN** the turn has no checkpoint and no current decision
- **THEN** the guard does not deny the call

#### Scenario: A refused or failed ask releases the reservation

- **WHEN** the question review denies the call, or the timed ask is cancelled or fails before dispatch
- **THEN** the provisional reservation is released and a later legitimate ask is allowed

## ADDED Requirements

### Requirement: Structured standing grant

The host SHALL authorize a `granted` assumption only from a dated
`.dsh/goal-continuity/grants.json` entry whose `question` equals `questions[0].question`, whose
`option` equals the recommended label, and whose `resource` is a whole token in the question, all
normalized. `action` is a required description and SHALL NOT widen it. `AGENTS.md` prose SHALL NOT
authorize it. A malformed entry SHALL be ignored; the host SHALL revalidate before confirming.

#### Scenario: Exact recommended option is authorized

- **WHEN** the entry's `question` equals the question subject, its `option` equals the recommended
  option label, and its `resource` appears as a whole token in the question
- **THEN** the host confirms the `granted` assumption

#### Scenario: Different question with the same label is rejected

- **WHEN** the entry names the same resource and option label but a different question subject, such
  as a read question and a switch question
- **THEN** the host does not confirm the assumption

#### Scenario: Rephrased action is accepted

- **WHEN** the entry's `question`, `option`, and `resource` match exactly but its descriptive `action`
  is phrased differently
- **THEN** the host confirms the assumption

#### Scenario: Composite option is rejected

- **WHEN** the entry names only `read stand status` but the recommended option is
  `read stand status and switch stand mode`
- **THEN** the host does not confirm the assumption

#### Scenario: Identifier prefix does not match

- **WHEN** the entry names `rack-1` and the question asks about `rack-10`
- **THEN** the host does not confirm the assumption

#### Scenario: Missing option is ignored

- **WHEN** an entry has a date and resource but no `option` or no `question`
- **THEN** the entry authorizes nothing

#### Scenario: Prose grant is ignored

- **WHEN** the only permission is a dated sentence in `AGENTS.md`
- **THEN** the host does not confirm the assumption

#### Scenario: Malformed entry is ignored

- **WHEN** an entry lacks `date`, `resource`/`scope`, or `action`, or a value is not a string
- **THEN** the entry authorizes nothing

### Requirement: Owner resume acknowledgment coverage

A successful owner `/goal resume` acknowledgment SHALL cover only the questions whose reply carried a
selection or custom text. A skipped sibling SHALL keep its hold and SHALL NOT be covered by the
acknowledgment.

#### Scenario: Skipped sibling stays held

- **WHEN** a reply answers one question, skips its sibling, and the owner resumes with the
  acknowledgment built from that reply
- **THEN** only the answered question is acknowledged and the skipped sibling's hold remains

### Requirement: Direct-message decision revocation

Any direct user message after an assumption is recorded SHALL revoke it; no classifier MAY decide
that a message is informational. A `user-question-reply` matching the ask's call id records an
`answered` decision and supersedes that assumption; an ordinary message is not a confirmation. A
reply to one ask is not a direct message for another ask. A new turn requires a fresh reply, except
the first explicit later-turn amendment of the observed reply.

#### Scenario: Status message revokes

- **WHEN** a direct user message asks for status after the assumption
- **THEN** the assumption is revoked and no next round starts

#### Scenario: Confirmation is not a revocation

- **WHEN** a `user-question-reply` matches the pending ask's call id and the already selected option
- **THEN** the checkpoint records an `answered` decision, the assumption is marked superseded, and the
  route continues

#### Scenario: Independent replies do not revoke each other

- **WHEN** two independent asks are outstanding and one receives its `user-question-reply`
- **THEN** the other ask's assumption and answer epoch stay valid, and only the replied ask settles

#### Scenario: Ordinary direct message is not a confirmation

- **WHEN** an ordinary direct user message says "Yes, continue" without a matching reply event
- **THEN** the message is a direct message and the assumption is revoked

#### Scenario: Explicit revocation wins

- **WHEN** the direct user message withdraws the selected option
- **THEN** no later checkpoint carries the assumed decision and the withholding stays

#### Scenario: No text classifier

- **WHEN** a message mixes a status phrase with a directive or a revocation
- **THEN** the message is treated as a direct message and the assumption is revoked

#### Scenario: New turn needs a fresh answer

- **WHEN** a new turn starts and the pending ask was answered in an earlier turn
- **THEN** only a fresh answered decision, or the first explicit amendment of the reply the host
  observed when it arrived in the same epoch, releases the dependent lane
