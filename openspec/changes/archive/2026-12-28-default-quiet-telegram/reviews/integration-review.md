# Integration review — default-quiet-telegram

- Reviewer: `integration-reviewer`, fresh read-only subagent session (not the author)
- Final reviewed commit: `75caaf68e` (code revision `0b33b128c`; later commits are plan/review
  records only)
- Verdict: PASS (after repair rounds)
- Date: 2026-12-28

## Scope and evidence checked

The reviewer checked the combined tree against `proposal.md`, `design.md`, `tasks.md`, all delta
requirements/scenarios in `specs/telegram-bridge/spec.md`, `reviews/spec-review.md`,
`reviews/lane-1.md`, `reviews/lane-2.md`, `reviews/lane-3.md`, `reviews/conformance.md` and
`reviews/gif-evidence.md`.

Verified checks on the final tree (code unchanged since `0b33b128c`; latest gate after merge):

- 25 Telegram + working-principles test files, 212 tests passed (Telegram 195, principles 17);
  final merged gate `verify:changed` 34 files / 366 tests passed.
- `pnpm build && git diff --exit-code`: clean.
- `pnpm gen:check`: 803 generated files match for 25 plugins.
- `pnpm validate:repo`: 1799 files, 25 plugin packages, no problems.
- `pnpm validate:composition`: setup bundle composes on DSH 0.4.0-rc.1.
- `pnpm validate:installer`: passed on the merged tree, exit code 0 (`install.ps1 enables the setup
  on DSH 0.4.0-rc.1`).
- `openspec validate default-quiet-telegram --strict`: valid.
- Vendored Telegram README/lib and working-principles contract match their sources; working tree
  clean.

## Requirement/scenario matrix (summary)

Full requirement/scenario evidence is in `reviews/conformance.md`; the reviewer independently
checked it and confirmed the following outcome:

- **Topic verbosity control** — all six scenarios `met`, including `Mode survives title refresh`
  after the atomic `topic.patch` fix and both-order tests; leader change/restart is met by replicated
  `HubTopic.verbose` with indirect test evidence.
- **Agent artifact prompt guidance** — all three scenarios `met` (runtime-gated
  `dsh-studio:telegram-bridge` section, order 150, 314/600 bytes; tool description; joinable node
  has no section).
- **Fallback contract artifact rule** — `met` (contract keeps main's code-first line plus the
  conditional artifact rule, 1197/1200 bytes, registered section 1335/1600 bytes; vendored copy
  matches).
- **Completion and error notifications** — every scenario `met` for the new quiet/verbose final
  identity behavior, including legacy missing final, empty/whitespace fallback, failed and
  uncertain identity dedup, quiet mid-turn switch, and unstreamed final after `/verbose`. Inherited
  single-host wording ("while delivery is suspended", error text not naming the session title) is
  unchanged and recorded as inherited.
- **Remote input** — all scenarios `met`; inherited reference rows for settled-reply and cold
  selection cite code paths where no direct test exists (pre-existing).
- **Assistant text streaming** — all new/changed scenarios `met` (single forwarding in verbose,
  quiet suppression, identity dedup, text-only blocks, archived prompt filter); inherited
  single-host gaps remain explicitly marked `gap (inherited)`: archived assistant/turn-end delivery
  guard, older-turn working-marker wording, suspended-echo refusal semantics.
- **Owner-message echo** — all scenarios `met` (verbose quote, quiet suppression, literal text,
  dedup, ordering, trim, plain fallback); suspended-echo refusal marked `gap (inherited)`.
- The conformance matrix overstatements previously reported were corrected; inherited base-spec
  gaps are not introduced or worsened by this change.

## Findings and closure

1. **Lost update between concurrent topic proposals (initial integration review: FAIL).**
   Full-topic `topic.bind` snapshots could overwrite `verbose`, title, or pin when proposals applied
   out of order. Fixed in `f0952f43e`: `topic.patch` command merges only supplied fields in the
   state machine; `updateTopicTitle`, `pinTopicMessage`, and `handleVerbosity` use it; deterministic
   tests cover both apply orders. Re-review confirmed `met`.
2. **Plan mishandled mixed-version `topic.patch` followers and rollback (intermediate review: FAIL).**
   Fixed in `1094259eb` / `90dc663de`: proposal, design D2/Risks/Migration, tasks, docs/README
   explain old followers have no handler (state machine yields no state, invalid replica), old
   leader can overwrite via stale `topic.bind`, safe upgrade is followers first / old leader last or
   stop-the-world, no new leader or patch until every voter is upgraded, and no `/verbose`/`/quiet`
   in a mixed cluster. Rollback correction in `75caaf68e`: rollback to pre-change code is unsafe
   after any `topic.patch` enters the Raft log; safe rollback requires stop-the-world restore of
   pre-change state/log or a compatibility handler; extra `verbose` field is harmless only before
   any `topic.patch` is committed. Re-review confirmed `met`/PASS.
3. **Conformance bookkeeping (repeated intermediate FAILs).** Updated to merged revision
   `0b33b128c`, atomic-patch evidence, honest inherited gap labels, and actual merged gate results
   (including background `validate:installer` exit 0). Final re-review confirmed PASS.

## Deferred non-blocking notes

- Inherited base `telegram-bridge` spec wording from the removed single-host bridge (suspension
  refusal/marking, archived-assistant guard, working-marker turn scenarios) is unchanged; this
  change marks those rows `gap (inherited)` and does not attempt to rewrite the base spec.
- No live Telegram bot/chat GIF is available in this environment; `reviews/gif-evidence.md` records
  the sanitized automated evidence and the reason. A live capture can be made after deployment.
- The `topic.patch` mixed-version hazard is documented rather than capability-gated because the
  mesh protocol has no negotiation for Telegram commands; rollout must follow the documented order.
