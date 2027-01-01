# Lane Review 1 — add-automation-leader-placement

- Change: `add-automation-leader-placement`
- Worktree: repository worktree `add-automation-leader-placement`
- Branch: `add-automation-leader-placement`
- Lane tasks: `tasks.md` 1.1–1.5
- Reviewed commit: `4274be10e` (lane base `1e18da3a9b1c149b3aca47cfb52fcf9823e10b95`)
- Reviewer route: preferred Codex, actual Codex read-only `subagent_codex` sessions; the backend cannot continue a session, so each round used a fresh independent read-only reviewer; no credentials, tokens, keys, or secret values were included
- Reviewers: `lane-review-placement` at `1bc01419263875cc428116ce1a947638c8b5aa41` (BLOCKED); `lane-rereview-placement` at `a2d463fa2` (BLOCKED); `lane-rereview2-placement` at `47b756884` (PASS); `lane-rereview3-placement` at `4274be10e` (PASS after integration-review repairs)
- Review date: 2026-12-29
- Scope: tasks 1.1–1.5, the whole lane diff from the fresh base, unit and real-DSH integration tests, pinned DSH `0.4.0-rc.1` Agent/Session/Schedule/Storage contracts, error paths, mixed batches, lifecycle unload/reload, and generated outputs
- Validation reported by the reviewer at `4274be10e`: 53 affected tests passed, `pnpm gen:check` passed, `pnpm validate:repo` passed, changed `lib/**` matched in-memory compilation, setup copies were current, DSH pin unchanged

## Verdict

**PASS** at `4274be10e`

No blocking findings remain. The reviewer made no file changes and wrote no review record.

## Review history

- `1bc014192` — **BLOCKED** by `lane-review-placement`: wrong Schedule `every` timing shape; mixed-batch rewrite clobbered later pre-step listener changes; claimed full lifecycle was not tested on real pinned DSH Agent/Session/Schedule.
- `a2d463fa2` — **BLOCKED** by `lane-rereview-placement`: mixed-batch rewrites still lost later listener text and extra content blocks could make leader-only reminders pass; the real-DSH lifecycle still lacked pending reminders at unload/reload boundaries and a combined two-Session busy/lease-change scenario.
- `47b756884` — **PASS** by `lane-rereview2-placement`: both remaining blockers were repaired at the root and covered by regressions; no new blockers.
- `4274be10e` — **PASS** by `lane-rereview3-placement`: refreshed after integration-review findings; both new defects fixed at the root with regressions and no new blockers.

## Closed findings

1. **Wrong Schedule `every` timing shape.** The initial canary and tests nested `{ every: { every_seconds } }`. Commit `a2d463fa2` uses the pinned flat `{ kind: 'every', every_seconds: N }` in the canary and tests.
2. **Mixed-batch rewrite clobbered later pre-step listener changes.** Commit `a2d463fa2` re-filtered the actual decision messages after `next()`; commit `47b756884` locates the pinned reminder payload in any text block, requires the pinned `[SCHEDULE REMINDER]`/`[SCHEDULE REMINDER BATCH]` header, rewrites only the `reminders_json` line, and removes only Schedule framing lines/block while preserving listener-added lines and additional content blocks. Regressions cover listener-modified prompt text, added text lines, extra content blocks, and a leader-only reminder with a second block.
3. **Claimed full lifecycle was not tested on real pinned DSH.** Commit `a2d463fa2` added a real-DSH harness using pinned Agent, AgentLoop, SessionStore, StorageDomain/Schedule, and real model-step assertions. Commit `47b756884` adds the two-Session lifecycle test covering a held busy model call, queued ordinary input, leader→follower→leader lease changes, one-shot/recurring/mixed/submit deliveries, pending reminders processed as ordinary while unloaded and suppressed after reload restores marks, later pre-step listener context, and observed events, model requests, receipts, and next occurrences.
4. **Additional defect found during the real-DSH lifecycle work.** Schedule `[SCHEDULE CHANGE]` notices also carry `schedule_id_json`, so the parser previously mistook them for reminders. The parser now requires the pinned reminder header, leaves change notices and other unrecognized Schedule-format Messages unchanged with a warning, and has a regression test.
5. **Post-`next()` filter re-read a mutable registry.** The integration review found that `clear()` inside `next()` could let a previously marked leader-only reminder pass on a follower in the same step, contradicting design.md's snapshot rule. Commit `4274be10e` snapshots the registry once before the waterfall and uses that snapshot predicate for both passes; the regression `uses one registry snapshot across next() and applies concurrent clears to later steps` verifies concurrent clears affect only later steps.
6. **Unrecognized Schedule warnings were skipped on leader and empty-registry branches.** The integration review found 0 warnings in those states. Commit `4274be10e` scans claimed Schedule messages for unrecognized framing before the leader/empty-registry early return, using the same warning helper as the filter; regressions cover both states through `onPreStep`.

## Verified grounds

- `canary.ts` and tests use the pinned DSH `0.4.0-rc.1` flat `every_seconds` timing and `new_once` targets.
- Reminder framing recognizes one-shot `schedule_id_json` and batch `reminders_json` under `[SCHEDULE REMINDER]`/`[SCHEDULE REMINDER BATCH]`; source observations and ordinary Messages are preserved.
- The real-DSH integration suite exercises Schedule receipts/next occurrences, `Run now`, `submit()`, busy-Session continuation, mixed-batch rewriting, unload/reload persistence, and the combined two-Session lifecycle.
- Generated `lib/**` and `packages/setup` vendored copies match sources; `dsh.json` stays at `0.4.0-rc.1`; no DSH core, Client, or setup-default changes were introduced.
- Service errors, registry compensation, corrupt-registry refusal, and fail-open unload behavior remain covered.
- At `4274be10e`, the post-`next()` pass uses the same registry snapshot as the first pass, and unrecognized Schedule-format warnings fire on leader, empty-registry follower, and marked-follower states.

## Non-blocking observations

1. The integration test adapter's `abort()` releases only holds that have not yet started; an assertion failure before an explicit release can leave an active hold blocked. This is test-cleanup hardening only, with no product behavior impact, and is deferred.
2. Verification ran on Node `26.15.1`, outside the manifest's declared Node `>=24.22.3 <25` range; the supported-Node gate result is tracked in the integration review as an environment limitation.
