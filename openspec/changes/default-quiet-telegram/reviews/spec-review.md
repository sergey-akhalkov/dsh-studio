# Spec review

- Reviewer: `spec-reviewer`, fresh read-only subagent session (not the plan author)
- Reviewed commit: `e97f2f364`
- Verdict: PASS
- Date: 2026-12-28
- Rounds: 2

## Initial review (commit `71451d822`): FAIL

Blocking findings and closures in `e97f2f364`:

1. `Agent artifact sharing to Telegram` was duplicated as an ADDED requirement while the base spec
   already owned it and the delta dropped base invariants. Closed by leaving the base requirement
   untouched and adding narrow requirements `Agent artifact prompt guidance` and
   `Fallback contract artifact rule`.
2. `Completion and error notifications` contradicted D1, lost base SHALLs, and sent nothing for a
   legacy silent turn-end without `final`; outbox-id dedup did not clearly cover refused or
   uncertain identities. Closed by restoring the completion SHALLs, adding generic fallback for a
   legacy turn-end without `final`, stating queued/delivered/refused/uncertain identity rules and
   scenarios for quiet/verbose dedup, legacy fallback, refused and uncertain text, and extending
   task 1.1 to cover them.
3. Mixed-version Hub leadership was not handled. Closed by documenting the rolling-upgrade order
   (upgrade every Hub candidate before `/verbose` or `/quiet`; the old leader keeps pre-change
   streaming and may treat the commands as prompts) in proposal, design, migration plan and task
   3.1.
4. Runtime gating was over-claimed for the tool description and fallback rule. Closed by limiting
   runtime gating to the Telegram prompt section; the tool description exists whenever the tool is
   registered and the fallback rule is conditionally phrased.
5. The quiet immediate set omitted lifecycle notices. Closed by including lifecycle notices such as
   the archive notice in the quiet default scenario.
6. The General-topic wording forbade served commands. Closed by stating that bare text is not
   admitted as a prompt, `/verbose` and `/quiet` are ignored there, existing commands keep working,
   and adding a General-topic commands scenario.

Non-blocking notes were addressed for implementation in task 1.1, 1.3, 3.1 and 4.2: dedup tests,
legacy fallback budget/limits, generated-output single writer, README and rolling-upgrade docs, and
the full gate build drift check.

## Re-review (commit `e97f2f364`): PASS

The reviewer confirmed all six blockers are closed, the delta has no duplicate requirement names,
`openspec validate default-quiet-telegram --strict` passes, and the design/tasks match the base
requirements. No blocking findings remain.

## Amendment review — identity-based final dedup (commit `de585afd2`)

- Reviewer: `spec-reviewer`, fresh read-only subagent session (not the author)
- Reviewed commit: `de585afd2`
- Verdict: PASS
- Date: 2026-12-28

The implementation refined turn-end dedup after the first PASS: the final assistant text is sent once
when its outbox identity is unknown in either mode (including a quiet turn switched to `/verbose`
before turn-end), while queued/streamed/failed/refused/uncertain identities are never repeated and a
missing/empty/whitespace final uses the fallback. The amendment updates proposal.md, design.md D1/D2
and adds the delta-spec scenario `Unstreamed final text is delivered after switching to verbose`.
`openspec validate default-quiet-telegram --strict` passes and the reviewer confirmed the plan
matches the final code and tests with no blocking findings.

## Amendment review — atomic topic patches and mixed-version rollout (commits `f0952f43e` … `1094259eb`)

- Reviewer: `spec-reviewer`, fresh read-only subagent session (not the author)
- Reviewed commits: `7ea577ace`, `1094259eb`, `90dc663de`
- Verdict: PASS
- Date: 2026-12-28

Integration review found a lost-update race when topic title/pin/verbosity updates wrote full
`topic.bind` snapshots. The plan now specifies the new replicated `topic.patch` command that merges
only supplied fields into the current topic, used by `updateTopicTitle`, `pinTopicMessage`, and
`handleVerbosity`, with both-order regression tests. The amendment also documents the mixed-version
hazard accurately: old followers have no handler for `topic.patch`, so their state machine yields no
state and the replica becomes invalid/diverges; an old leader may overwrite fields through stale
`topic.bind` and treats `/verbose` or `/quiet` as prompts. Safe order: update followers first and
the old leader last (or stop-the-world), with no new leader or patch until every voter is upgraded
and no `/verbose`/`/quiet` in a mixed cluster. The reviewer confirmed all blocking findings closed
and the plan matches code, tests, docs, and conformance.

## Amendment review — merge with origin/main docs removal and code-first contract (commit `3063934fe`)

- Reviewer: `spec-reviewer`, fresh read-only subagent session (not the author)
- Reviewed commit: `3063934fe` (merged code revision `0b33b128c`)
- Verdict: PASS
- Date: 2026-12-28

`origin/main` removed the root `docs/` folder and added a code-first rule to the working-principles
contract. The amendment drops this change's former edits to `docs/telegram.md`, `docs/plugins.md`,
and `docs/principles.md`, records documentation in the plugin README, root README Telegram row,
source, tests, and delta spec, keeps the main code-first contract line alongside the shortened
artifact rule (`With telegram_send_file, ... to Telegram before ending the turn`, 1197-byte asset,
1335-byte registered section), and updates conformance to the merged gate (verify:changed 34 files /
366 tests, build diff clean, gen:check 803, validate:repo 1799, composition/installer passed, strict
valid). `openspec validate default-quiet-telegram --strict` passes; no blocking findings remain.

## Amendment review — rollback safety after `topic.patch` (commit `75caaf68e`)

- Reviewer: `spec-reviewer`, fresh read-only subagent session (not the author)
- Reviewed commit: `75caaf68e`
- Verdict: PASS
- Date: 2026-12-28

The Migration Plan now states that rolling back to pre-change code is unsafe after any
`topic.patch` enters the Raft log because the old state machine has no handler and yields no state;
safe rollback requires stop-the-world restore of pre-change state/log or a compatibility handler.
The extra `verbose` field is harmless only before any `topic.patch` is committed. The reviewer
confirmed no other "harmless rollback" claims remain and `openspec validate --strict` passes.
