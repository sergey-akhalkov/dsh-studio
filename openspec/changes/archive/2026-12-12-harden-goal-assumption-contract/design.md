# Design

## Context

See `proposal.md` for the five-round non-convergence and the real P0s. The current plugin infers
intent from free text in three places: `informationalDirectMessage` classifies a message as a status
query, `grantSourcesDigest`/`datedGrantPresent`/the grant matcher accept prose and word-level
overlap, and `hostDecisionMerges` carries late answers with a `supersededBy` check. The reviewers'
findings change with every patch because each heuristic classifies examples, not a contract.

Constraints: the assumption feature is security-sensitive; the goal-continuity surface is a single
hot file `packages/plugin-goal-continuity/src/host/index.ts`; generated `lib/**` and the vendored
setup copy are committed; the archived-change re-reviews and the `v0.12.0` audit cutoff depend on
this change.

## Goals / Non-Goals

**Goals:**

- One deterministic grant contract: a `granted` assumption is authorized only by a dated structured
  `grants.json` entry with the exact question and recommended option and a `resource` whole token in
  the question; `action` is a required description and never widens it.
- One deterministic decision lifetime: an assumption is bound to its ask, turn, and epoch; any direct
  user message revokes it; a new turn needs a fresh answer.
- Remove the text classifiers and verb lists that produced the rotating P0s.
- Keep the existing question-review classification and the workspace-resource path.

**Non-Goals:**

- No new capability; the change stays in `goal-continuity`.
- No change to the block review, the recovery ladder, the checkpoint schema, or the review-approval
  marker; only the assumption/grant/decision paths.
- No migration of the owner's prose grants by the plugin; the owner writes `grants.json` entries.
- No attempt to preserve the previous lenient behavior for status messages or cross-turn late
  answers; the safe side is chosen and documented.

## Decisions

- **Structured grant source only.** `grants.json` is the only authority for `resource: granted`.
  Entry schema: `{ "date": "YYYY-MM-DD", "question": "Switch the stand to fixture mode?", "option":
  "Switch to fixture mode (Recommended)", "resource": "stand", "action": "switch the stand to fixture
  mode" }` (`scope` is accepted as the resource alias). A malformed entry is ignored. `AGENTS.md`
  stays visible to the reviewer as context but never authorizes a `granted` assumption.
  *Alternative rejected:* keep prose grants and add negation parsing; that is the class that failed
  five times. *Alternative rejected:* a verb dictionary; the reviewers showed both false allow and
  false deny.
- **Exact recommended-option identity.** A `granted` authorization names the single question and the
  recommended option exactly: the entry carries the question text in `question` (the value of
  `questions[0].question`), the option label in `option`, and a `resource` that appears as a whole
  token in the question, all compared after case/whitespace normalization. The `action` is a required
  human-readable description and does not widen the authorization. A different question, a partial
  action match, a different option, or a missing `question`/`option` authorizes nothing. The owner
  copies the question text and the recommended option label into `grants.json`. The host revalidates
  the same entry immediately before confirming the assumption.
  *Alternative rejected:* phrase/substring matching of the action; the spec review reproduced a
  read-only grant authorizing a composite "read and switch" option and the same option label
  authorizing a different question. *Alternative rejected:* resource matching alone.
- **Direct-message revocation.** Remove `informationalDirectMessage` and the status exception. Any
  direct user message after the assumption invalidates the trust. A confirmation is a
  `user-question-reply` event whose call id and selected option match the pending ask; an ordinary
  direct message, including "Yes, continue", is not a confirmation and revokes. The assumption
  record and the checkpoint carry the turn and epoch; `hostDecisionMerges` accepts an answer only for
  the recording turn and only while the ask is unresolved, and the same check applies to a
  model-supplied `answered` entry in the `work_checkpoint` call. The automatic merge applies the
  confirmed-replacement check in every branch, so an answer to a replaced call is never merged.
  *Alternative rejected:* a narrower status whitelist; the reviewer demonstrated a mixed
  status+revocation sentence that any whitelist can misclassify.
- **Assumption continuation vs late answer.** The assumption remains valid for the next autonomous
  round when no direct user message intervenes. A late user answer is accepted only as a new
  `user-question-reply` event to the original ask call, received after the turn boundary; an answer
  already recorded in the previous turn is never reused. The one exception is the first explicit
  later-turn amendment in `fix-goal-decision-amendment`: a reply the host observed when it arrived,
  still unrecorded, and still in its epoch may be recorded by an explicit checkpoint in a later turn.
  A journal-only, restored, or model-supplied answer the host did not observe arrive is refused. The
  duplicate-ask guard does not block the
  reply to the original call. A matching reply records `answered`, marks the assumption superseded,
  and continues the same route; it is never both current and superseded. A fresh reply to the
  original open ask is merged in its turn even when no assumption record exists (a user-only review).
  A reply to one ask revokes only that ask's assumption and never advances the epoch: independent
  replies in one turn do not revoke each other.
- **Read-path parity.** The supervisor's reads (`latestCheckpointPlan`, `receiptDecisionsFor`,
  `liveContinuationPlan`) apply the same turn, epoch, and revocation check as the write path. The
  workflows close check (`packages/plugin-workflows/src/host/parity.ts`) checks the epoch and the
  revocation for an `answered` decision as well as an `assumed` one, and accepts the newest call's
  answer when a re-ask superseded the earlier call; a recorded answer from an earlier turn does not
  release the lane on its own. A saved receipt settles a reply only when the checkpoint's write
  order follows that reply's event; an earlier write cannot settle a later answer. The owner-resume
  acknowledgment covers only the questions whose reply carried a selection or custom text, so a
  skipped sibling keeps its hold. The close reads the full question set from the sent ask, so a
  reply that skips a sibling keeps it open; a revoked answer whose question the last plan no longer
  names does not re-demand an amendment. A damaged journal row or a non-array `entries` field makes
  the whole journal unreadable, never partially readable. A review or acceptance journal that exists
  but cannot be read is
  never treated as absent: the hold stays and the close refuses until the record is readable, and
  the close carries the journal's read state separately from absence so a saved answered decision
  cannot lift the hold while the accepted-amendment evidence is unreadable. The supervisor and the
  close re-check every assumed decision in the saved checkpoint through the supervisor's own live
  eligibility, not only the one the bottleneck names, resolving a clipped ask id through the saved
  decision key. A current-format assumed decision needs its readable, authentic question review;
  only the explicitly supported pre-v2 (version 1) record marker may keep a receipt-only fallback.
- **One re-ask after a closed question.** When the original question is settled and its answer is no
  longer usable, the duplicate guard allows one fresh ask with a new call id; the new call supersedes
  the earlier call for that decision, the close and supervisor read the newest authenticated answer
  as current, and the earlier answer is recorded as superseded. A restart whose reconciled guard is
  still pending may use the journal's final answer for the same allowance when no live observation
  exists; a live process amends instead. The reply may be the immediate
  `tool/result` answer or a later `user-question-reply`. A re-ask that needs a fresh human answer is
  not eligible for automatic assumption: a `pending` result keeps the withholding until the human
  reply. A fresh ask for a skipped batch question links to the original call that owns that
  question; the confirmed answer clears only that question's hold. The skipped-question right is per
  question: a fresh ask that repeats an answered question is denied, and a partial replacement covers
  only the questions it repeats, so the original call keeps its other answers recordable. The settled
  Telegram question
  path (`commitSettlement`) cannot accept a reply, so this is
  the supported way to obtain a fresh answer after the turn boundary.
- **Pre-goal answered exception.** A genuine answered decision recorded before the first goal carries
  no epoch and is accepted for that first turn; it is not carried into the adopted goal's epoch. An
  `assumed` decision still requires a goal and an epoch. The close check also receives the sequence
  number of the last direct user message: a pre-goal answered checkpoint written before a later
  revocation is refused until amended.
- **Reviewer instruction boundary.** The shipped `assets/blocker-review.md` currently treats a grant
  found in workspace instructions as a `not-blocker` reason. Update the question-review branch so
  `AGENTS.md` prose is context, not authority; the block-review rules for goal blocks stay.
- **Same-turn late answers only.** A late answer recorded in the turn that asked the question may
  supersede the assumption; a later turn carries nothing and waits for a fresh answer. This removes
  the cross-turn `supersededBy` carry that produced the revoked-answer P0s.
- **Turn and epoch binding.** The existing `GoalEpoch` stays; every assumption and checkpoint also
  records the turn. The trust key covers the ask, the question digest, the structured grant entry
  (when `granted`), and the epoch. A restart re-review restores trust only for the epoch the record
  was written under; a material edit before the restart leaves the record stale and keeps the
  fresh-decision wait instead of rewriting it under the new epoch. A legacy record without
  `turn`/`epoch` is expired evidence, not an absent one, so the restart does not migrate it.

## Risk posture

- **Deployment model.** The plugin runs in the owner's workspace. `grants.json` is an owner-maintained
  local file; the host reads it and never writes it. The agent's own write access to `.dsh` is not
  removed by this change: a session that can edit the file can in principle grant itself a
  permission. This residual threat is accepted for the current single-owner deployment; the owner
  keeps the file outside the agent's write scope or makes it read-only when that matters.
- **Authority boundary.** The question text and the recommended option are data. They select a grant
  entry; they never create one. Only the dated `grants.json` entry whose `option` identifies the
  recommended option authorizes a `granted` assumption.
- **Data loss / exposure.** A wrong grant can authorize a reversible user-resource action (for
  example switching and restoring a stand). The exact question/option identity, the resource
  boundary, the revalidation, and the single-entry rule bound that risk; no data is deleted by the
  assumption itself.
- **P1 budget.** The review threshold applies: after a unit's third round only a new P0 blocks. The
  change accepts P1 hardening findings (over-blocking, narrower phrasing, migration ergonomics) once
  the P0 classes are closed.



- [Over-blocking] A legitimate grant phrased differently from the question/option no longer
  authorizes → the owner rewrites the grant to the recommended action; the pending withholding is
  visible and recoverable by answering the question.
- [Breaking change for prose grants] Profiles that keep permissions in `AGENTS.md` lose `granted`
  assumptions → documented migration to `grants.json`; `workspace` assumptions keep working.
- [Status messages now revoke] A status question invalidates an assumption → the user answers the
  pending question; this is the safe side and removes the mixed-message P0 class.
- [Existing assumption files] Records without a turn are not carried across a turn → they are
  treated as expired and need a fresh answer.
- [One hot file] Both lanes touch `index.ts` → the change is one lane; the serial tail runs the
  generated output and the full gate.
- [Cutoff inventory] The two named archived sections are not the whole `v0.12.0` gap; the spec
  review found `2026-12-03-add-session-notifications` (seven checked tasks, no records). Before the
  cutoff changes, enumerate every post-`v0.12.0` archive with missing records and either include them
  in the backfill or move the cutoff restore to its own change.

## Migration Plan

1. Land the source change with the new tests; `pnpm build` and `pnpm gen` refresh the committed
   `lib/**` and the vendored setup copy.
2. Document the `grants.json` schema and the prose-grant removal; the owner adds entries for any grant
   that must keep working.
3. This plugin's own change runs the normal spec review, task reviews, and integration review.
4. After the change archives, re-run the archived sections with missing records; the new PASS
   records replace the patch-loop findings. Enumerate the full post-`v0.12.0` gap first
   (`add-autonomy-loop`, `add-recommended-autonomy`, `add-session-notifications`, and any other
   archive the inventory names); if the inventory is larger than this change's scope, keep the
   `v4.0.0` boundary and restore `v0.12.0` in a dedicated follow-up change with its own acceptance
   criterion.
5. Rollback: revert the source and generated commits; the old prose behavior returns, together with
   the P0 class.
