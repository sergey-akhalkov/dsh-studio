# Design

## Context

The three instructions under `packages/plugin-workflows/assets/reviews/` contain conflicting
verdict rules. Their output sections require empty findings for `PASS`, while their review
thresholds allow scheduled P1 observations. Focused integration adds a stricter exception in
both its instruction and `packages/plugin-workflows/src/host/review.ts`.

`parseReviewVerdict` already accepts a `PASS` carrying P1 findings and correctly linked open P1
confirmations. `executeAttempt` subsequently rejects those verdicts for focused integration.
The parser receives prior IDs without their recorded severities. Because each accepted verdict
supplies the next focused inventory, an intermediate `FINDINGS` can downgrade an unresolved P0
and allow a later `PASS`.

The operating documentation, rendered prompt, repository instructions, and working-principles
skill disagree about when to stop patching. Lead-facing settlement messages also direct the
implementation lead to fix every finding, including scheduled P1 observations.

The existing evidence contract binds the contents of the active change directory, including
`issues.md`. Writing deferred observations there after review invalidates whole-spec and
integration evidence.

## Goals / Non-Goals

**Goals**

- Review the simplest solution that satisfies the approved requirements and preserves safety.
- Apply one evidence-based blocking threshold across review scopes and successive rounds.
- Keep scheduled observations visible without requiring another repair round or invalidating
  review evidence.
- Give reviewers and implementation leads a consistent repair order and stopping rule.
- Preserve the original severity of unresolved findings throughout focused re-review.

**Non-Goals**

- Redesign existing plugins or remove behavior required by an approved plan.
- Score elegance, impose complexity quotas, or introduce a new blocking finding class.
- Add a reviewer, model, schema, configuration option, UI, scheduler, or persistent counter.
- Change review ownership, snapshot selection, retry policy, merge authorization, or archive
  authority.
- Exclude additional files from review digests or weaken archive continuity checks.
- Reconstruct historical finding identities from records created before this change.

## Risk posture

The change applies to the shipped review workflow in an installed setup. Its supported envelope
covers independent spec, task, section, and integration reviews using the existing review inputs,
record stores, and full or focused comparison rules.

Reviewer output is untrusted. Losing an unresolved blocker, corrupting an approval, or silently
dropping a recorded observation is a data integrity failure. Accepting a stale, malformed, or
unresolved P0 verdict is a gate bypass. Neither is acceptable.

The acceptance cases are:

- A focused integration re-review closes a prior P0, retains a correctly confirmed P1, reports
  a new P1, and passes for the current digest.
- An intermediate `FINDINGS` cannot relabel a still-open P0 as P1, even when it reports another
  legitimate P0. A later round cannot obtain approval through that downgrade.
- Deferring a P1 through existing local review records leaves task approval coverage, the
  whole-spec digest, and the integration digest unchanged.
- Mixed findings produce consistent P0 repair and P1 deferral guidance at initial settlement
  and subsequent presentation.

The P1 defect budget for the repair round is zero additional P1-only fixes. Defer those
observations unless the approved work already resolves them. Hypothetical failures and unsupported
scenarios do not expand the envelope. An absent risk posture retains conservative calibration.

## Decisions

### 1. Review the simplest sufficient solution

Update `review-spec.md`, `review-task.md`, and `review-integration.md` together with
`renderReviewPrompt` in `review.ts`.

The spec reviewer checks whether the proposed requirements, states, interfaces, and mechanisms
are necessary and mutually consistent. Task and integration reviewers check whether the implementation
can eliminate unnecessary branches, ambiguous inputs, duplicate mechanisms, or invalid states while
preserving the approved behavior.

A defect finding explains the observable failure and recommends the smallest repair that removes
its cause. Optional simplification advice may appear outside the verdict block. It creates no
finding, approval condition, or additional round. Preserve the existing single JSON verdict and
finding vocabulary.

### 2. Use the same P0 threshold across every verdict

Remove the focused integration zero-finding instruction and the corresponding rejection in
`executeAttempt`. Remove integration-only plumbing used solely for that exception.

Carry the complete, frozen prior inventory from `focusedAttempt` through `prepareAttempt` to
`parseReviewVerdict` in `packages/plugin-workflows/src/host/review.ts`. Use its existing stable
per-record IDs and recorded severities as the authority for the current comparison.

Validate both `PASS` and `FINDINGS` before publication:

- Confirm every prior ID exactly once. Require exactly one linked finding for every open ID
  and none for a closed ID.
- Compare each linked finding's severity and any explicit confirmation severity against the
  original recorded severity of that open finding. Reject mismatches on either verdict.
- Preserve the recorded severity at every accepted transition. A still-open P0 must remain P0
  through every intermediate `FINDINGS`, regardless of other findings or their order.
- Require all prior P0s closed for `PASS`, explicit P1 severity for every open confirmation,
  and only P1 findings. Permit new P1 observations.
- Reject invalid output through the existing `invalid-output` path. Never publish the rejected
  findings as a valid successor inventory or issue a portable approval from them.

`priorFindingsOf` reads the latest authoritative record, and `publishReviewOutcome` stores the
accepted findings. Validating each transition before storage preserves the original severity by
induction. A carried finding retains its classification when its per-record ID changes. No
additional history store, global finding identity, or verdict field is needed.

An invalid attempt may settle as `ERROR` under existing rules. It supplies no eligible focused
inventory. A subsequent full review must independently establish its verdict. A claimed `PASS`
that replays prior IDs without an authoritative focused inventory cannot establish their closure.

Keep digest matching, complete inventories, invalid-output handling, and publication checks.
A reviewer returns `PASS` with scheduled observations when no P0 remains. The engine never
converts an explicit `FINDINGS` or `ERROR` into approval. Local records retain observations,
and portable task approvals keep their existing empty findings array.

Preserve the focused comparison and conflict-resolution rules covered by
`review-changes-before-merge`, including a fresh verdict for an uncovered resolution at an equal
digest. Reconcile the overlapping `Focused integration re-review` requirement during spec sync.

### 3. Bound repair work without weakening the gate

Use one initial review and one repair followed by re-review per unit. A P1-only result passes on
the first round. A remaining or newly reproduced P0 after the repair round sends the work back
to design or parks the change. A repeated failure class calls for examining the structural
cause before another edit.

The working budget guides the reviewer and lead. The engine retains uncapped review eligibility,
its existing restart rules, and `maxBlocks` steering bounds. Only a current `PASS` satisfies the
review obligation. A redesign or changed review input remains subject to ordinary review.

Use the existing local review records under `.dsh/workflows/records/` as the active deferral
record. A P1 is deferred by retaining it in the valid verdict and leaving the reviewed inputs
unchanged. No additional write is required. Collect outstanding observations from lane records
during the existing handoff and preserve their substance in the handoff before a record is
superseded or its worktree is retired.

`specDigest` and `reviewDigest` in `packages/plugin-workflows/src/host/evidence.ts` bind
`issues.md` as a change artifact. Keep that behavior. Do not create or edit the active change's
`issues.md` merely to defer a P1 after review. Do not add a digest exclusion or place observations
in portable approvals.

At closeout, consolidate unresolved P1 observations from local records and handoffs. Preserve the
standard archive transition byte for byte. `merge-authorization.ts` verifies the archived copy
against the reviewed change and rejects additional archive edits.

After the standard archive and any managed merge relying on that integration evidence have
completed, record the remaining observations in the archived change's `issues.md` as a separate
documentation follow-up under the existing archive audit rules. Preserve existing entries and
avoid duplicates. If the change is parked or the transition is incomplete, retain the local
deferrals and postpone that follow-up.

Do not reopen an accepted or deferred observation without fresh evidence of an in-envelope P0.
A mandatory focused confirmation still reports a deferred open P1 when it appears in the prior
inventory.

### 4. Repair causes in a fixed order

Use the following order in the shipped reviewer instructions, `docs/workflows.md`, and
`packages/plugin-working-principles/assets/working-principles/SKILL.md`.

1. Remove the unnecessary path.
2. Eliminate the state that permits the failure.
3. Simplify or tighten the contract.
4. Reuse or consolidate an existing mechanism.
5. Repair the shared root cause.
6. Add a local guard only when the earlier options cannot satisfy the approved contract.

Keep required validation, error handling, and safety checks. Add a regression at the affected
boundary for a reproduced defect. A repair round cannot introduce new supported scenarios,
requirements, or mechanisms outside the approved plan. Record proposed scope changes separately.

Align `AGENTS.md` and `docs/contributing.md` with the same rules. Leave the always-on
`contract.md` and its prompt budget unchanged.

### 5. Align initial and repeated guidance to the implementation lead

Use the same concise repair instruction wherever the host presents a `FINDINGS` verdict:
fix reproduced P0 blockers, retain and defer P1 observations in local review records, and
re-review the repaired unit within the working budget.

Apply the wording to initial settlement and stored-verdict settlement in `review.ts`, queued
settlement in `review-scheduler.ts`, and the corresponding recovery, whole-scope, refusal,
and readiness messages in `index.ts`, `engine-gates.ts`, `gates.ts`, and
`integration-readiness.ts` under `packages/plugin-workflows/src/host/`.

Reuse the existing message construction and fresh-round command helpers. Share the repair
wording where practical. Do not introduce a separate message protocol or require new severity
counts in stored settlements.

Preserve verdict names, finding totals, concentrated-class summaries, digest and record
references, unit selectors, explicit fresh-round actions, delivery bounds, and structured
settlement identity. An `ERROR` retains its failure-specific remedy. A recorded `FINDINGS`
continues to block under the existing rules, including a historical verdict containing only
P1 observations. Fresh review remains the route to a new verdict.

## Risks / Trade-offs

- **Subjective simplification could prolong review.** Require evidence for findings and keep
  optional advice outside the verdict.
- **An intermediate verdict could erase a blocker.** Validate every open finding against its
  authoritative inventory on both verdict types before publication. Exercise successive rounds
  through the real record and approval paths.
- **Deferral could invalidate current evidence.** Keep active deferrals in local records and
  verify the relevant digests and approval checks remain unchanged.
- **Local observations could be lost during handoff.** Collect unresolved P1s before replacing
  records or retiring lane worktrees and consolidate them at closeout.
- **An archive edit could invalidate merge evidence.** Keep the archive transition unchanged
  and schedule the separate `issues.md` update after dependent authorization has completed.
- **Repeated messages could restart unnecessary repairs.** Exercise initial settlement, recovery,
  and repeat presentation with the same mixed verdict.
- **A short repair budget could be mistaken for automatic approval.** Preserve every gate and
  require redesign or parking when a P0 remains.
- **Overlapping specification changes could restore the old threshold.** Preserve the merged
  conflict-review scenarios and verify the final synchronized requirement.
