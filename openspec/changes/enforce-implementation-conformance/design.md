# Design

## Context

See proposal.md for motivation. The existing flow has three different review scopes:

- `spec-review` reviews the plan before implementation.
- `task-review` is a historical snapshot of one checked task or section and does not invalidate when
  later tasks change the tree.
- `integration-review` runs on the combined worktree after all tasks are checked. Its first full
  round already asks whether delta-spec requirements hold in the current code, whether later tasks
  regressed earlier guarantees, and whether spec, design, tasks, code, tests, and docs agree.

The gap is enforcement and coverage. The integration rubric classifies a demonstrated mismatch as
P1, and P1 observations do not block `PASS`. Focused rounds look only at the diff since the prior
reviewed tree. The verdict schema has no per-requirement evidence, so completeness is unproven.
The workflows agent archive gate already requires a current integration `PASS` for a complete,
non-empty plan independently of `openspec/review-approval.json`; it does not inspect the content of
that verdict beyond digest/currency.

## Goals / Non-Goals

**Goals:**

- Make a final implementer conformance check mandatory in planned changes and visible in every
  installed workspace through the packaged OpenSpec plugin.
- Make the independent integration review prove coverage of every delta-spec requirement and
  scenario and block `PASS` on any approved-change conformance gap.
- Keep coverage intact through focused re-review and bind the archive gate to the complete ledger.
- Reuse the existing reviews, records, and archive gate; add no review stage or dependency.

**Non-Goals:**

- Change the general P0/P1 severity rubric for unrelated defects or make all P1 observations block.
- Replace task reviews with a whole-change review.
- Require project-local `openspec/config.yaml` edits for portability.
- Provide a machine-checkable ledger for spec-less changes (`skip_specs: true`), which have no
  formal delta-spec requirement IDs; their final task and prose review remain required.
- Change the separate task-approval semantics of `openspec/review-approval.json`.

## Decisions

### 1. Final task is planned, not injected or keyword-checked

Add the mandatory final serial conformance task to:
- `packages/plugin-openspec/assets/guidance/task-lanes.md`, already appended at load time to the
  packaged `openspec-propose`, `openspec-update-change`, and `openspec-apply-change` skills;
- the `spec` step prompt in `packages/plugin-openspec/assets/workflows/change-intake.json`.

The rule makes the implementer compare proposal goals, design decisions, and every delta-spec
requirement and scenario with the delivered tree, cite code and tests/checks, and fix every gap
before the task closes.

Whole-spec review gets a matching P0 `plan-shape` rule. It judges whether the task exists and has
adequate scope from the plan text. The engine must not look for keywords or markers in `tasks.md`:
that would be a heuristic authority over plan completeness. The existing prose spec review is the
authority and already rejects plans with findings.

### 2. Conformance is a separate blocking condition with a structured ledger

The engine derives the expected conformance IDs from the frozen delta specs under
`openspec/changes/<change>/specs/**`:
- capability path is the spec path relative to `specs/` without `spec.md`;
- every `### Requirement:` contributes one requirement row;
- every `#### Scenario:` under it contributes one scenario row;
- a requirement ID combines the capability path and normalized requirement heading; a scenario ID
  adds the normalized scenario heading, so the parent requirement is part of the key and identical
  scenario names under different requirements stay distinct;
- only duplicate full IDs (for example, two scenarios with the same heading under the same
  requirement) make the expected set invalid and fail closed, so those headings must be unique.

The prompt lists the expected IDs. The reviewer returns `conformance` rows with `id`, `status`
(`met` or `gap`), and non-empty `evidence`. The evidence names implementation and a test or check;
a gap links a finding through a `conformanceId`. The engine validates the returned ID set exactly
(no missing, duplicate, unknown, or evidence-free row) before publishing any verdict. Findings get
a `spec-conformance` class; proposal/design contradictions use it without a delta-spec ID.

Conformance is orthogonal to the general P0/P1 severity:
- any `gap` forces `FINDINGS`, even when the underlying defect would be general P1;
- a proposal or design contradiction that is demonstrated in the tree forces `FINDINGS`;
- P1 observations outside approved commitments remain non-blocking and may accompany `PASS`.

This avoids turning all hardening observations into archive blockers while making an approved
requirement mismatch impossible to pass.

The existing P0-only rules would contradict this exception if left unchanged. The delta therefore
uses `## MODIFIED Requirements` for `Review verdict contract`, `Previous-finding confirmation`,
`Focused integration re-review`, `Review finding classification`, `Settled verdict surfacing`,
`Review risk posture`, `Bounded review and repair guidance`, and `Deferral preserves review
evidence`. The implementation also updates the shared severity/rubric text in the review prompt
and the repair/re-run messages so one blocking conformance gap always means `FINDINGS`, while an
ordinary non-blocking P1 still permits `PASS`.

Reuse the existing OpenSpec requirement-block parser in `merge-authorization.ts`, or extract its
spec-block logic into a shared helper and add scenario-heading extraction. Do not invent a second
Markdown grammar. For `skip_specs: true`, the expected ID set is empty and the existing prose
integration review behavior remains.

### 3. Every focused integration verdict still carries the whole ledger

The existing focused round receives prior findings and the bounded diff. Extend its prompt context
with the prior conformance ledger. Its new verdict must still include every current expected ID:
affected rows are re-verified against the current tree, unaffected rows may carry prior evidence
forward. The engine validates the full set exactly as for a full round.

If the prior integration record has no valid ledger (including pre-change records), if the frozen
plan changes expected IDs, or if the diff cannot be bound to the prior reviewed tree, the round is
full rather than focused. This guarantees the ledger exists and covers the current plan before a
focused `PASS` can be accepted.

### 4. Archive gate validates the ledger, not project marker presence

The agent archive path already calls the integration archive refusal for a complete, non-empty
plan and ignores `openspec/review-approval.json`. Extend that same gate to require:
- a current integration `PASS` on the current plan and worktree digest;
- an all-`met` conformance ledger for the current expected IDs;
- a valid record schema containing the ledger.

A missing, stale, gap-carrying, malformed, or old-schema record is refused with the fresh
integration-review remedy. No marker opt-in is added, and no new marker opt-out is coupled to the
conformance gate; the marker's task-approval semantics stay as specified in `review-approval`.
The explicit user-clicked archive remains the human override. Archived history is untouched.

### 5. Storage and evidence bind existing inputs

Store `conformance` in the existing integration review record alongside `digest`, `verdict`,
`findings`, and `reviewedTree`. Reuse the existing snapshot, digest, record publication, and stale
verdict rules. No new store, receipt, or approval artifact is needed.

## Risks / Trade-offs

- [Reviewer can rubber-stamp `met`] → Require concrete implementation and test/check evidence per
  row, make gaps blocking even at P1, keep the independent reviewer, and retain focused patch
  review. Structure prevents silent omissions, not dishonest or mistaken semantic judgment.
- [Large delta specs make the prompt and verdict long] → Rows are short IDs and evidence strings;
  focused rounds reuse unaffected evidence. No additional reviewer round is introduced.
- [Conformance evidence and prior ledgers contain repository text or secrets] → Apply the existing
  review trust-boundary, text-length, record-sanitization, and secret-exclusion rules to the new
  evidence when stored and when replayed in a focused prompt; malformed or oversized evidence is
  rejected rather than copied into a record or approval.
- [Active changes blocked by old integration records] → Expected: one fresh integration review on
  the final tree is the migration remedy; archived changes are not invalidated.
- [Heading renames change IDs] → The plan digest also changes, so a full review is required and
  recomputes IDs. Same scenario names under different requirements are distinct; genuine duplicate
  full IDs fail closed rather than guessing identity.
- [Spec-less changes lack mechanical coverage] → Their final task and prose review still require
  conformance; mechanical ID coverage is intentionally scoped to formal delta specs.

## Risk posture

Deployment and trust model: the plugin runs in the local DSH process on the developer machine and
uses the already-configured external reviewer provider (the shipped `spawn`/`codex-cli` reviewer or
its configured fallback). The prompt already carries frozen repository snapshots, diffs, change
artifacts, and prior findings; this change adds conformance rows and prior ledgers to the same
provider boundary. The reviewer reply remains untrusted data parsed as JSON and validated before
publication. No new network destination, credential, or approval authority is introduced.

Blocking criteria:
- corrupting, overwriting, or losing review records, conformance rows, or approvals is a P0 failure;
- sending credentials or secrets to a reviewer or persisting them in conformance evidence, a
  replayed prior ledger, or a record is a P0 exposure failure;
- bypassing ledger validation, snapshot/digest integrity, or the archive gate, or turning a
  conformance gap into `PASS`, is a P0 failure;
- another demonstrated in-envelope defect in this feature is P1 with its evidence and fix, and may
  be recorded without blocking when it is outside approved-change conformance.

The P1 defect budget is zero additional P1-only hardening fixes in a repair round; non-blocking
observations remain scheduled in the local record. New evidence and prior ledgers MUST pass the
existing text bounds, sanitization, and secret-exclusion rules before storage and before replay to
the reviewer; missing, malformed, duplicate, or oversized coverage is rejected, never approved.
This posture never hides findings or downgrades a safety violation.

## Migration Plan

- Ship the updated plugin assets, review schema, prompts, validation, and archive gate together.
- After installation, new and revised plans carry the task rule without any project config edit.
- Existing active changes with an old integration `PASS` need one fresh integration review before
  an agent archive; the refusal names that action. Archived changes stay as they are.
- Existing plans that repeat a scenario name under different requirements remain valid because
  the full ID includes the requirement. A plan with genuinely duplicate full IDs fails closed and
  must make those headings unique before conformance review; no automatic rename or disambiguation
  is performed.
- Rollback reverts the package behavior; no durable data conversion is required because review
  records remain local and digest-bound. A fresh review republishes a record after any rollback or
  re-upgrade.
