# Spec Delta

## MODIFIED Requirements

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

- **WHEN** the model supplies an `assumed` entry without a matching, still-pending ask outcome and trusted host assumption
- **THEN** the entry is rejected and the dependent work stays withheld

#### Scenario: Contradictory answer changes the next route

- **WHEN** the user selects another option after a default was assumed and the fixture already restored
- **THEN** the next round applies the selected route as a new action and the checkpoint records the answer and correction

#### Scenario: Host assumption is merged

- **WHEN** a checkpoint names a `user_decision` bottleneck whose pending ask has an authenticated host assumption and the model supplied no decision for it
- **THEN** the record stores the assumption as an `assumed` decision and the digest covers it

#### Scenario: Model entry wins

- **WHEN** the model supplies an authenticated `assumed` or `answered` decision for the same ask
- **THEN** the tool keeps that entry without duplicating or overriding it

#### Scenario: Persisted decision is read without a model entry

- **WHEN** the host persists an eligible merged `assumed` or `answered` decision and the model supplied none
- **THEN** the supervisor and close gate read the persisted decision when evaluating that checkpoint

#### Scenario: Late answer supersedes

- **WHEN** a pending ask receives a human reply after its default was assumed
- **THEN** a checkpoint recording that reply stores the actual answer form and marks the assumption superseded

#### Scenario: Late answer across a turn boundary is not carried

- **WHEN** a later turn supplies no explicit amendment and receives no fresh reply
- **THEN** the host does not automatically merge the earlier human answer, including after a restart

#### Scenario: First reply in a later turn is accepted

- **WHEN** a still-open ask receives its first structured reply in a later turn
- **THEN** the reply can be authenticated and recorded in the turn that received it

#### Scenario: Contradictory answer reverses the reversible part

- **WHEN** a late human answer selects a different option
- **THEN** the next round reverses the reversible part as applicable and records the answered decision

#### Scenario: Model-supplied old answer is rejected

- **WHEN** a later checkpoint supplies an answer that has been revoked, superseded, recorded in an earlier checkpoint turn, or invalidated by a goal epoch change
- **THEN** the tool refuses the entry with the applicable reason and writes no successful amendment

#### Scenario: Recorded answer is not reused

- **WHEN** one turn records an answer and a later turn needs a fresh decision but only the earlier receipt exists
- **THEN** the supervisor recognizes historical settlement of the original ask and the earlier receipt does not authorize the new decision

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

#### Scenario: Inadmissible ask is not merged

- **WHEN** a pending ask has no reversible default, an inadmissible resource, or no authenticated host assumption
- **THEN** the checkpoint carries no merged assumption and dependent work stays withheld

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

#### Scenario: Original open ask answer is merged

- **WHEN** a checkpoint runs in the turn a human reply answers the original open ask and its review
  recorded no assumption
- **THEN** the answered decision is merged into the checkpoint under the same call, turn, and
  revocation checks

#### Scenario: Replaced call answer is not merged

- **WHEN** a confirmed re-ask replaced the earlier call, the successor is still pending, and the
  predecessor receives a reply in the current turn
- **THEN** the host merge adds no decision for the predecessor and only the current call is eligible

#### Scenario: Bare explicit amendment is rejected

- **WHEN** the checkpoint supplies an `answered` decision for a reply present only in a restored or
  seeded history and the host did not observe it arrive
- **THEN** the entry is rejected and the lane waits for a fresh answer

## ADDED Requirements

### Requirement: Retirement of an obsolete human-answer hold

When an outstanding human answer is provably revoked, superseded, or outside the current goal epoch, the supervisor SHALL retire the request to amend that answer and report the reason. It SHALL release only the matching answer hold and SHALL evaluate current bottlenecks, other waits, and stop conditions before continuing. Retirement MUST NOT supply a decision or acknowledge an ask on the owner's behalf.

#### Scenario: Direct message revokes the reply before amendment

- **WHEN** a direct user message follows the answer and a later checkpoint explicitly claims that answer
- **THEN** the writer reports revocation and rejects the claim
- **AND** when a fresh independent `continue` plan subsequently qualifies, the supervisor records why the obsolete hold was released and resumes once

#### Scenario: Objective edit invalidates an outstanding answer

- **WHEN** the owner changes the objective after the reply and before its first amendment, including changing it back to its original text
- **THEN** the old choice cannot authorize a checkpoint in the new epoch, even when only the live `goal/changed` path observed the edit and revert, and the supervisor retires the old amendment request with a visible reason
- **AND** a qualifying plan for the new objective can continue without recording the stale answer

#### Scenario: A revoked answer with a skipped sibling keeps the sibling held

- **WHEN** a multi-question call answered one question and skipped another, and a later direct message revokes the answered one
- **THEN** the hold remains for the skipped question and no resume occurs until a fresh decision or replacement ask settles it

#### Scenario: A pre-write revocation retires with an independent plan

- **WHEN** a direct message revokes the reply before any checkpoint recorded it and a fresh independent `continue` plan qualifies
- **THEN** the historical amendment wait ends and the goal resumes once
- **AND** a dependent plan written with no replacement decision keeps the hold for a fresh outcome

#### Scenario: A failed dependent-plan write keeps the fresh-decision hold

- **WHEN** the revocation arrives after a dependent plan was written and the model's next dependent plan write fails
- **THEN** the last successful dependent plan keeps the hold and no resume occurs

#### Scenario: Ordinary goal progress preserves the answer

- **WHEN** only a normal resume, round increment, or cap extension intervenes before the explicit amendment
- **THEN** the epoch still matches and the outstanding reply remains eligible

#### Scenario: A live dependency still needs its own outcome

- **WHEN** the old answer is revoked and the current plan still names its `user_decision` bottleneck or a replacement ask remains pending
- **THEN** the dependent lane stays withheld for a current authenticated outcome, and the notice identifies the outstanding decision

#### Scenario: A newer reply supersedes only its own ask

- **WHEN** a newer structured reply replaces an earlier choice on one ask while another ask also has an outstanding answer
- **THEN** only the latest valid reply can amend the first ask and the second ask retains its own amendment requirement

#### Scenario: A higher-priority stop is preserved

- **WHEN** the journal contains an obsolete amendment wait and the durable withholding names `done` for another subject
- **THEN** reconciliation stops reporting the obsolete amendment, preserves `done`, and starts no round

#### Scenario: Revocation after a successful write

- **WHEN** a direct user message or material goal change invalidates a checkpoint decision after it was written but before close
- **THEN** the close refuses the stale receipt and retiring the obsolete answer cannot satisfy its decision-dependent plan

#### Scenario: Skip is not a release event

- **WHEN** a question returns an empty selection and no custom answer and the only subsequent event is a turn boundary
- **THEN** the writer refuses an `answered` entry for the skipped question and the decision remains withheld
