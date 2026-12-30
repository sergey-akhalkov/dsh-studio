# Integration Review — add-auto-goal-and-user-only-blockers

- **Change**: `add-auto-goal-and-user-only-blockers`
- **Final reviewed HEAD**: `c4288d3e5` (combined code/tests/guidance at `a295bd230`; merged base `origin/main` `8f2248bb5`)
- **Final reviewer**: `integration-review3-auto-goal` (fresh read-only Codex subagent)
- **Verdict**: PASS
- **Final gate on this tree**:
  - `DSH_SKIP_UPDATE=1 pnpm check` passed (typecheck, lint, build, full Vitest: 297 passed / 1 skipped files, 3798 passed / 5 skipped tests).
  - `DSH_SKIP_UPDATE=1 pnpm verify:changed` passed (`verify:changed:static` and full affected suite; shared inputs changed).
  - `DSH_SKIP_UPDATE=1 pnpm validate:repo` passed (2230 files, 27 plugin packages).
  - `DSH_SKIP_UPDATE=1 pnpm build` passed (27 packages, 10 client bundles); `git diff --exit-code` was clean.
  - `pnpm gen:check` passed (928 generated files match; 27 plugins, 1 library).
- `dsh.json` remains pinned to `0.4.0-rc.1`; no existing DSH dependency pin moved (added test dependencies are pinned to `0.4.0-rc.1`).
- The full gate was re-run after merging the latest `origin/main` (`8f2248bb5`, whose only new changes were `profiles/desktop.plugins.json` selection syncs) and passed with the same results.

## Review history

| Round | Reviewed tree | Reviewer | Verdict | Findings and closure |
| --- | --- | --- | --- | --- |
| 1 | `d985c0123` | `integration-review-auto-goal` | FINDINGS | `preTool` cached an invalid stop verdict for repeated `update_goal blocked` calls with the same goal/revision/reason, violating the requirement that every model-proposed block receives a fresh read-only validator. Closed in `ce61a9899` by removing the cache state/logic and replacing the test with two independent validator calls under changed circumstances. |
| 2 | `b24ca5117` | `integration-review2-auto-goal` | PASS | Prior finding closed; merged `origin/main` (`03a42cec8`) and regenerated output (`a295bd230`); lane 1 re-review PASS on `a295bd230`, lane 2 PASS unchanged; full gate and conformance evidence verified on the merged tree. |
| 3 | `c4288d3e5` | `integration-review3-auto-goal` | PASS | After `origin/main` advanced with only `profiles/desktop.plugins.json` sync commits (`60f150663`, `1d5b1e2e2`), merged `8f2248bb5`, re-ran the full gate (passed), verified conformance/GIF records and absence of code/guidance changes; no findings. |

## Final review scope

The reviewer checked the combined tree and lane reviews against every delta requirement and scenario, proposal goal, design decision, and the full-lifecycle multi-session load scenario; the `reviews/conformance.md` matrix; `reviews/spec-review.md`, `reviews/lane-1.md`, `reviews/lane-2.md`; source, tests, README and generated `lib/**`/setup vendor output; the merged base `03a42cec8`; full gate results; rollback limits and failure paths; and the no-goals. It confirmed that lane 1's fresh-validation repair removed all `lastBlockKey`/`lastBlockOutcome` state and cache bypasses, that the repeated-proposal test observes two validator calls and the changed outcome, that generated output matches source, and that no lane PASS is stale for the merged tree.

## Seam pass (task 3.4)

**No safe simplification.** The compact blocker/goal rules appear in both the always-on fallback contract and the OpenSpec delivery guidance because the spec requires the always-on contract to carry them while active workflow guidance remains authoritative for workflow procedure. The Host hook and pre-execute validator use the stock Goal Service, goal tools, and `goal-round-driver`; they add only the direct-message trigger/evidence and independent validation, with no competing driver or duplicate lifecycle. Removing the remaining small parser/prompt helpers would change tested contracts or add churn without reducing state or mechanisms. No code change was made during the seam pass.

## Rollback, failure paths, and visible evidence

- Rollback is version downgrade or disabling the `dsh-studio-goal-loop` row; stock `/goal`, Goal Service, goal tools, and `goal-round-driver` remain, and no durable migration is required. Verified by source composition and full-lifecycle/unit tests.
- Failure paths verified: rejected/removed/throwing/aborted publication, technical failure with backoff rearm, unavailable stop/resume validator, owner Stop/pause/clear/round-limit preservation, failed goal creation containment, and restart persistence.
- No-goals verified: no upstream DSH edits, no durable schema change, no new plugin/driver, no goal `complete` validation.
- Visible behavior: `packages/plugin-openspec` Client rulebook instructions/notes and goal notices change their wording. No approved prototype/reference exists because no interaction flow changed; the final-tree GIF pass is task 3.8 and must be recorded before opening the PR. Any code change after this PASS requires a fresh integration review.

No blocking findings remain. This review record is bookkeeping and changes no reviewed implementation input.

## GIF pass (task 3.8)

- **Final-tree code commit**: `a295bd230` (captured through `2ad28e621` docs state; no code/UI changes after integration PASS; the later `8f2248bb5` merge only synced `profiles/desktop.plugins.json`).
- **Artifact**: `openspec/changes/add-auto-goal-and-user-only-blockers/evidence/rulebook.gif` — 1280×900, 3 frames, 700/700/2400 ms, 229,693 bytes, SHA-256 `13B7258C8D1F55148A183B2DD8DAE82E96E312D0104BBC9596C912D3F394A78A`.
- **Capture**: isolated dev host started from the final tree with throwaway `DSH_HOME`/`DSH_DEV_HOME` under the worktree `.tmp`; the OpenSpec plugin's real Client rulebook was opened through **Configure OpenSpec** in Microsoft Edge (the only permitted browser) and rendered frames were captured through Edge CDP and assembled into the GIF. The `computer_recording` DSH preview was unavailable for this invoking session, and the live profile was never used or modified. Temporary dev home, Edge profile and frames were removed after capture.
- **Inspection**: the final frame clearly shows the Update rulebook card with the updated visible sentence `reports met, missing, stale, not applicable or unresolved gaps`, followed by the Apply card; spacing, alignment, typography and wrapping are readable at 1280×900 with no clipping or overlap in the inspected frames. No secrets, machine paths or unrelated sessions are visible. No visible defect was found, so no code change or repeat integration review was needed.
- **Attachment**: committed to the branch and attached in the PR body as an embedded image link to this tracked GIF (task 3.9).
