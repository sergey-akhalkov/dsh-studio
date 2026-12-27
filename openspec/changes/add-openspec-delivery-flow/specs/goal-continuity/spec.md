# Spec Delta

## ADDED Requirements

### Requirement: Evidence stops automatic continuation without Workflows

A fresh plan with outcome done MUST stop and withhold. An unresolved or pending user_decision MUST stop; answered or eligible assumed decisions continue only while current and unrevoked. At close, each assumed decision SHALL be re-checked live against switch, epoch, trust, authentic question review and grant eligibility; saved digests are insufficient. A direct user message after an assumption revokes it. A no-outcome pending ask MUST withhold. The phase MUST NOT change.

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

#### Scenario: Withdrawn grant refuses the close

- **WHEN** a saved checkpoint carries an `assumed` decision whose structured grant was withdrawn, its
  option description changed, or its review became unreadable before the close
- **THEN** the close refuses and requires an amended checkpoint with a fresh decision, even when the
  record's write-time digest still matches

#### Scenario: Resumable plan stops nothing

- **WHEN** the latest fresh plan declares `outcome: continue` with a worker-start or lead-action bottleneck
- **THEN** the plan stops nothing, an armed goal keeps running, and a disarmed goal is resumed


#### Scenario: Pre-v2 receipt-only fallback

- **WHEN** a saved pre-v2 assumed decision carries its explicit legacy marker and an authentic readable review
- **THEN** the receipt-only fallback may apply to that assumed decision, and never to an answered decision

## MODIFIED Requirements

### Requirement: Checkpoint goal epoch

A checkpoint with an assumed or answered decision SHALL carry the goal epoch (goal id, objective digest, material-change counter) when a goal exists; a genuine answered decision before the first goal carries none. An objective edit after the write, including a revert, or a direct-message revocation SHALL make the decision stale until an amended checkpoint; ordinary resume, round increment or round-cap extension preserves it. A saved receipt MUST follow that reply's event.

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

#### Scenario: Only selected or custom-text questions are answered

- **WHEN** a reply carries an empty selection for a sibling and no non-whitespace custom text
- **THEN** that sibling is skipped, is not counted as answered, the writer refuses an `answered` entry
  for it, and its hold stays until a confirmed answer

#### Scenario: Custom text without a selection is answered

- **WHEN** a reply carries an empty selection and non-empty custom text for a question
- **THEN** the question counts as answered and a confirmed `answered` decision with that custom
  answer covers it at the close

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
  withdrawn or changed, its description or epoch no longer matches, its trust or review is
  unreadable, or a direct message revoked it, even when the bottleneck names another one
- **THEN** the close refuses and requires an amended checkpoint with a fresh decision

## REMOVED Requirements

### Requirement: Evidence stops automatic continuation

**Reason**: The Workflows close no longer exists, so the duplicate close path and its Workflows verifier are removed.

**Migration**: Use the goal supervisor and existing checkpoint epoch rules; no Workflows close is run.
