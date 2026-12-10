# Tasks

Single lane: the implementation edits one shared hot file,
`packages/plugin-goal-continuity/src/host/index.ts`, so parallel writers would conflict. The
generated output and the repository gate are the serial tail.

## 1. Structured grant contract (owns `packages/plugin-goal-continuity/src/host/index.ts` grant paths)

- [x] 1.1 Parse `.dsh/goal-continuity/grants.json` as an array of entries with a `YYYY-MM-DD` date, a
  `resource` (or `scope`), an `action`, an exact `question` subject, and the exact recommended
  `option` label; ignore malformed entries. Verify: unit tests accept a complete entry and ignore
  missing-field, non-string, non-date, missing-question, and missing-option entries.
- [x] 1.2 Replace the prose/word-list authorization with the exact question/option identity: the
  entry's `question` equals `questions[0].question`, its `option` equals the recommended label, and
  its `resource` appears as a whole token in the question; `action` stays descriptive. Verify: tests
  pass for an exact match, including a rephrased `action`, and fail-safe for a partial read-only
  option, a composite "read and switch" option, a different option, a different question with the
  same label, a `requested` or `No permission` sentence, and the paired `rack-1` / `rack-10` resource
  case.
- [x] 1.3 Stop `AGENTS.md` prose from authorizing a `granted` assumption; keep it only as reviewer
  context. Verify: a test with only an `AGENTS.md` dated grant withholds, and `docs/plugins.md`
  describes the structured entry.
- [x] 1.4 Revalidate the same entry before confirming an assumption. Verify: tests cover a withdrawn
  and a changed entry during the wait (withhold) and an unchanged entry (confirm).
- [x] 1.5 Update the shipped `assets/blocker-review.md` question-review branch so `AGENTS.md` prose
  is context, not a `not-blocker` authorization; keep the goal-block rules. Verify: a question with
  only a prose grant is not dispatched as a self-answered action, and a structured grant still works.

## 2. Decision revocation and turn scope (owns the assumption/decision paths in the same file)

- [x] 2.1 Remove `informationalDirectMessage` and the status-query exception; any direct user message
  after an assumption revokes it, while a `user-question-reply` with a matching call id and selected
  option records an `answered` decision and marks the assumption superseded. Verify: tests cover a
  status-only message, a mixed status+directive message, an explicit revocation, a matching reply
  (answered + superseded, not both active), and an ordinary "Yes, continue" message.
- [x] 2.2 Bind every assumption and reply to the ask call, turn, and goal epoch. A reply is accepted
  in the turn it is received for a still-open ask (before or after the turn boundary); an answer
  already merged in an earlier turn is not carried; the immediate `tool/result` answer and a later
  `user-question-reply` are both fresh answers. Verify: tests cover the same-turn supersede, the first
  reply after the boundary, and the old-answer non-reuse.
- [x] 2.3 Apply the turn/epoch/revocation check to the write path (`hostDecisionMerges` and a
  model-supplied `answered` entry in `work_checkpoint.decisions`), to the supervisor's read path
  (`latestCheckpointPlan`, `receiptDecisionsFor`, `liveContinuationPlan`), and to the workflows close
  check (`packages/plugin-workflows/src/host/parity.ts`) for `answered` decisions; pass the last
  direct-message sequence so a pre-goal answered checkpoint is refused after a revocation; remove the
  text-status and cross-turn `supersededBy` carry. Verify: tests cover a revoked late answer, a
  matching reply, a same-turn answer, a new-turn fresh reply, an old `answered` through `decisions`, a
  supervisor read that must not reuse the previous turn's answer, a close whose epoch advanced after
  the answered write, and the pre-goal revocation.
- [x] 2.5 Allow one fresh ask after the original question is settled and its answer is no longer
  usable; bind the reply (the immediate `tool/result` answer or a later `user-question-reply`) to the
  new call id, supersede the earlier call for that decision, and keep the duplicate guard for an open
  original. A re-ask that needs a fresh human answer is not auto-assumed. Verify: a test settles the
  first question, dispatches one re-ask, closes the turn with both answers in the journal, and
  releases the lane; a second re-ask while the first is open is denied; a pending re-ask withholds
  until the human reply.
- [x] 2.6 Check for a revocation after the assumption before restoring trust on restart. Verify: a
  test records an assumption, a direct user message, a restart, and a successful re-review; the
  dependent lane stays withheld.
- [x] 2.4 Keep the existing workspace-resource path and the question review classification unchanged.
  Verify: the existing assumption and question-review suites pass.

## 3. Documentation and generated output (serial tail)

- [x] 3.1 Document the `grants.json` schema (with the exact `question` as `questions[0].question`, the
  recommended `option`, and the descriptive `action`), the matching rule, and the prose-grant
  migration in `docs/plugins.md`; verify the documented example parses and resolves through the
  shipped grant check, and the file links are valid.
- [x] 3.2 Run `pnpm build` and `pnpm gen`; commit the regenerated
  `packages/plugin-goal-continuity/lib/**`, `packages/plugin-workflows/lib/**`, and both vendored
  copies under `packages/setup/node_modules/@dsh-studio/**`; verify `pnpm gen:check` reports 855
  generated files matching and a second `pnpm build`/`pnpm gen` leaves the tree clean.
- [x] 3.3 Run the native `pnpm typecheck` (not the rtk cache) and
  `pnpm exec vitest run packages/plugin-goal-continuity/test`; verify both exit 0.

## 4. Serial gate

- [ ] 4.1 Run the full `pnpm check` and `pnpm validate`; verify every step passes on the final tree.
- [x] 4.2 Start the spec review and the task review for sections 1/2 as due; verify the PASS records
  exist for the change. The integration review runs after every task is ticked (see the follow-up),
  because a tick changes the reviewed snapshot.

## Workflow follow-up

- Run the integration review after every task is ticked and its task-review PASS exists; archive the
  change after that PASS.
- Before any cutoff change, enumerate the full post-`v0.12.0` missing-record inventory
  (`add-autonomy-loop`, `add-recommended-autonomy`, `add-session-notifications`, and any other
  archive the audit names); re-run the affected sections and copy the new PASS records. If the
  inventory is larger than this change's scope, restore `v0.12.0` in a dedicated follow-up change.
- Restore `openspec/review-approval.json` `cutoff` to `v0.12.0` only after the inventory is closed,
  and prove `pnpm reviews:check --all` is green without exceptions.
