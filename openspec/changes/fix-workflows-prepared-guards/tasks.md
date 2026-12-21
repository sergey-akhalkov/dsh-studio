# Tasks

Commit the reviewed planning artifacts before dispatch. Lanes 1 and 2 can proceed independently from the contracts in the design. The lead owns the shared Host wiring and serial release preparation. Keep the live Workflows plugin disabled during development and independent review.

## 1. File-write recognition and shell attribution — owns `packages/plugin-workflows/src/host/gates.ts`, `packages/plugin-workflows/src/host/write-attribution.ts`, `packages/plugin-workflows/test/gates.test.ts`, `packages/plugin-workflows/test/write-attribution.test.ts`

- [x] 1.1 Add failing regression cases for the supported DSH `apply_patch` payload, including add, update, delete, move, multiple targets and an unsafe later target. Verify the baseline misses patch recognition and protection.
- [x] 1.2 Extend the shared write recognizer and validate every target in authorization. Verify protected paths, workspace escapes, malformed patches, both move endpoints and existing single-file conflict handling in `gates.test.ts`.
- [x] 1.3 Classify shell writes before rejecting external working directories. Verify sibling-worktree test scripts and Git inspections proceed while actual writers, redirections and compound commands retain escape protection. Run `pnpm exec vitest run packages/plugin-workflows/test/gates.test.ts packages/plugin-workflows/test/write-attribution.test.ts`.

## 2. Guard suspension accounting — owns `packages/plugin-workflows/src/host/runtime/contracts.ts`, `packages/plugin-workflows/src/host/runtime/spans.ts`, `packages/plugin-workflows/test/runtime/spans.test.ts`

- [x] 2.1 Extend the existing handler span and recorder with minimal accounting for explicitly measured guard suspension. Verify preparation time remains observable separately from own work and `next()` without changing numerical budgets.
- [x] 2.2 Cover suspension, resumed work, timeout and unchanged ordinary handler accounting with deterministic clock tests. Run `pnpm exec vitest run packages/plugin-workflows/test/runtime/spans.test.ts` and verify resumed work can still trigger a ceiling breach.

## 3. Serial Host wiring and regression coverage — owns `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/test/execution/change-lead-acceptance.test.ts`, `packages/plugin-workflows/test/runtime/handler-cutover.test.ts`, `packages/plugin-workflows/test/runtime/lane-guard-cutover.test.ts`, `packages/plugin-workflows/test/runtime/handler-spans.test.ts`, `packages/plugin-workflows/test/runtime/cold-start-live-wiring.test.ts`, `docs/workflows.md`

- [x] 3.1 Expose single-dispatch execution in the existing Change Lead acceptance harness. Reproduce the fresh-call-ID failure, remove the redundant proof stage and retain authoritative assignment and reservation handling. Verify first-call writes, fresh call IDs, capacity refusal, workspace escape and release on completion or failure.
- [x] 3.2 Verify complete patch intent reaches Change Lead admission and existing review-input invalidation. Cover equivalent `edit` and `apply_patch` targets and unsafe multi-file patches. Adjust existing attribution or counters only where a demonstrated inconsistency or failing regression requires it.
- [x] 3.3 Add bounded preparation notification to `send_message` and tagged worker starts with one shared 1,000 ms deadline per invocation. Wire the existing span recorder changes. Verify first-call continuation, successive messages, concrete denials, cancellation, timeout cleanup and absence of late or duplicate dispatch.
- [x] 3.4 Update existing lane guard tests to force genuine pending conditions explicitly. Verify held-lock fallback below 1,500 ms, fresh-call-ID reservation reuse, failed-call cleanup, competing writers, changed cwd and junction retargeting. Preserve existing tag validation and read-lane behavior.
- [x] 3.5 Schedule existing host readiness preparation earlier. Verify a ready `workflows start` avoids an unnecessary retry and the existing `worker-degraded-guard.test.ts` and `protected-live-wiring.test.ts` retain their protected-operation behavior.
- [x] 3.6 Update `docs/workflows.md` for write coverage, the bounded lane wait, legitimate retry conditions and suspension accounting. Run `pnpm exec biome check --write docs/workflows.md` and the affected existing Host regression suites with `pnpm exec vitest run`.

## 4. Serial integration and 7.10.3 release preparation — owns `packages/plugin-workflows/lib/**`, `packages/setup/node_modules/@dsh-studio/plugin-workflows/**`

- [x] 4.1 With no live review running, regenerate tracked output through `pnpm build` and `pnpm gen`. Inspect the generated diff and verify `pnpm gen:check` passes without hand-edited output.
- [ ] 4.2 Run `pnpm verify:changed` with `VITEST_MAX_WORKERS` unset. Verify the affected Workflows suites and existing lifecycle coverage pass, including the held-lock and multi-session regressions. Resolve failures in their owning suites without reducing the configured worker pool.
- [ ] 4.3 Run `openspec validate fix-workflows-prepared-guards --strict` and `pnpm validate:repo`. Stage only the intended changes, then verify `pnpm build`, `git diff --exit-code` and `pnpm gen:check` leave no generated drift.

## 5. Turn-close admission responsiveness — owns `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/test/admission-lock.test.ts`, `packages/plugin-workflows/test/runtime/turn-close-budget.test.ts`, `docs/workflows.md`

- [x] 5.1 Move heavy read-only completion-due, task-unit settlement, digest and review-unit preparation outside the workspace admission lock in `dispatchDueUnits`; cache tree/worktree digests within one settlement resolver and evaluate task review units across changes in parallel while keeping serialized freshness checks, run starts and due commits.
- [x] 5.2 Add a 30 s background turn-close preparation deadline with cooperative expiry, watchdog cleanup of `preparingTurnCloses`, pending cache and waiters, and ownership-safe finalization so an expired attempt cannot publish or clear a replacement.
- [x] 5.3 Add deterministic admission-lock regression coverage for a timed-out local waiter releasing the queue to the next contender while preserving cancellation, successor-safety and dead-owner tests.
- [x] 5.4 Update `docs/workflows.md` for the turn-close watchdog, preparation-outside-admission boundary and tool-result continuity; rebuild and regenerate tracked output.
- [x] 5.5 Precompute the shared workspace worktree digest once outside admission, release admission around active-event condition and whole-scope settlement evaluation, and reacquire a fresh verified hold before trigger starts; verify acceptance, condition, turn-close budget, handler-cutover and admission-lock suites.

## Workflow follow-up

- Obtain current independent specification and task-review PASS evidence, integrate the lane commits and verify `pnpm reviews:check --change fix-workflows-prepared-guards`.
- Run `pnpm issues:close --change fix-workflows-prepared-guards` and record the dry-run plan for any linked fixes. Leave issue closure to release closeout.
- Obtain the current integration PASS, synchronize the `workflows` delta and archive the change. Verify the archived result.
- Complete authorized integration against the current authoritative `main` head using the repository's exact-pair managed merge procedure.
- From the clean integrated release tree, run `pnpm release:prepare --version 7.10.3`. Verify the shared version bump and successful affected-module gate. Apply composition and installer checks when the documented input conditions require them.
- Stage the reviewed release outputs and verify `git diff --exit-code`, `git diff --cached --check`, `pnpm gen:check` and the release issue-close dry run. Commit and push the validated version bump to `main`.
- Verify CI validation, tag `v7.10.3`, GitHub Release and published market index. Leave tagging and publication to the release workflow.
