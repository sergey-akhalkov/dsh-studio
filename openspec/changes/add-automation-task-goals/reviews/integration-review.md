# Integration Review

- **Reviewer**: Subagent (`agent-32`; read-only Subagent fallback because preferred reviewer tool `subagent_codex` was not callable in this session; same reviewer used for the prior integration rounds, including the suspended review at `3eb15c75e`)
- **Session**: `agent-32`
- **Reviewed commit**: 5e0654c93
- **Verdict**: PASS
- **Findings**: none open (no must-fix; one optional documentation cleanup applied post-verdict in a reviews-only commit)
- **Redaction**: no credentials, tokens, API keys, passwords, or other secret values were present in the reviewed tree or reviewer requests; nothing secret was transmitted or repeated.

## Scope and merged base

- Branch `add-automation-task-goals`, reviewed at HEAD `b6571fefb` (clean worktree).
- `origin/main` at `1b49ea8e2` (`release: v11.0.0-rc125`) was merged in `7fa55d96f`; merged vendored outputs were refreshed in `d1edca6f9`. Installed DSH is `0.4.0-rc.2`; project version is `11.0.0-rc125`.
- Merge conflicts were limited to `packages/plugin-goal-loop/package.json`, its vendored setup copy, and `pnpm-lock.yaml`; resolution kept main's rc125/rc.2 versions plus the four branch-added goal-loop DSH devDependencies at rc.2 (`dsh-schedule`, `dsh-session-persistence`, `dsh-storage`, `dsh-storage-domain`), followed by output regeneration and frozen install.
- The change is limited to `packages/plugin-goal-loop/**`, `packages/plugin-dependencies/**`, their generated/vendored outputs, and OpenSpec planning/review artifacts. No upstream DSH change, new dependency, new UI, or general Automation protocol is introduced.

## Requirement and scenario coverage matrix

All 19 delta requirements and all 48 scenarios are met. The complete scenario-to-test matrix is in `reviews/conformance.md`; integration spot checks confirmed each row's evidence exists and covers the stated behavior.

### `goal-loop` (8 requirements — all met)

| Requirement | Verdict | Evidence |
| --- | --- | --- |
| Scheduled target-new goal trigger | Met | runtime eligibility/exclusion tests; pre-step integration; real `dsh-schedule` target-new, reminder-exclusion, and combined Dependencies cases |
| Scheduled goal timing and reentrancy | Met | runtime before-consumption/abort tests; pre-step async Schedule lookup and rejected/removed/aborted delivery tests; no SessionStore reentry |
| Scheduled goal state policy | Met | runtime active-armed preserved, owner-paused/validated-stop/round-limit closed, recoverable active-disarmed resume, owner-stopped not revived; fail-closed absent classification |
| Scheduled occurrence non-extension and idempotence | Met | runtime duplicate reject, history-failure reject, lookup-timeout/uncertainty fail-closed, deferred duplicate; lifecycle persisted duplicate-after-restart with unchanged model/tool counts |
| Scheduled trigger evidence isolation | Met | runtime schedule triggers leave direct-human evidence empty; pre-step direct-evidence isolation tests |
| Standard scheduled goal completion authority | Met | pre-step first-turn `update_goal complete` rejected by stock authority and next standard round completes; lifecycle standard-round completion |
| Durable owner-control classification | Met | runtime classifier owner Stop/pause/explicit-resume/clear/complete/round-limit tests; restored-attach tests; service continuation query |
| Recoverable continuation classification | Met | runtime technical-pause/retryable/validated-stop classifier tests; restored technical-pause attach asserts no resume at 4,999 ms and exactly one at 5,000 ms; full-lifecycle actual Host restart for technical-pause and retryable `prompt-rejected` |

### `dependency-maintenance` (11 requirements — all met)

| Requirement | Verdict | Evidence |
| --- | --- | --- |
| Goal creation after admission | Met | admission success/refusal/foreign-goal/duplicate tests; full-lifecycle admitted occurrence |
| Occurrence goal objective and bootstrap marker | Met | admission objective and bootstrap-marker/reconciliation tests; lifecycle goal objective assertion |
| Admission and goal failure containment | Met | admission missing-goal/missing-agent/throwing-agent/create-failure tests with admission preserved |
| Occurrence survives continuable goal turns | Met | admission normal/validated-stop/technical tests; lifecycle normal admitted round and technical-pause recovery |
| Terminal stop interrupts occurrence | Met | admission owner Stop/pause/clear/round-limit/completion tests; lifecycle owner-Stop and interrupted replay |
| Restart recovery keeps the same occurrence | Met | admission restart cases; lifecycle actual Host restarts for technical pause, retryable block, owner Stop, and finish-replay crash |
| Restart interruption without recoverable goal | Met | admission foreign/paused/terminal/reconcile cases; lifecycle restart owner-Stop |
| Recorded outcome satisfies occurrence goal | Met | admission outcome matrix; lifecycle finish `recorded: true` and standard `update_goal complete` |
| Already-finished finish returns persisted outcome | Met | admission replay/interrupted cases; lifecycle crash-before-result replay preserving persisted outcome and standard completion |
| Unsuccessful finish leaves work open | Met | admission invalid/no-started/interrupted cases; lifecycle interrupted replay |
| No completion shortcut in Dependencies | Met | source inspection (no Goal Service `complete`/`clear` calls); lifecycle standard round; foreign-goal no-mutation tests |

## Review currency

- **Spec review**: fresh read-only Subagent fallback (`spec-reviewer-1`) returned PASS at `f5be11b9f`; `pnpm exec openspec validate add-automation-task-goals --strict` is valid. The canonical admission check reports `state: pass` at `f5be11b9f`. The only planning change since the prior PASS (`4e3e29114`) is the `design.md:5` merged-base context sentence.
- **Lane 1**: PASS at `3a37fc22c` (decision source `4665cb685`, generated output `3a37fc22c`) by fresh read-only Subagent fallback `agent-31`. Goal-loop source and tests are unchanged by the merge; the merged tree re-verified all 80 goal-loop tests and full gate.
- **Lane 2**: PASS at `48a34c87b` for the branch's Dependencies source/assets/tests, unchanged through `3a37fc22c`. Merged-tree changes in Dependencies `lifecycle.ts`, `placement.ts`, `maintenance.md`, and `prompts.test.ts` are upstream `origin/main` changes from `1b49ea8e2`; the merged tree re-ran Dependencies host/assets tests (141 passed) and the full affected suite successfully. Lane records document this merged-base scope.

## Gate results (merged tree)

Verified by the reviewer and lead on `d1edca6f9`/`b6571fefb` (implementation inputs unchanged after the merge commit through the reviewed HEAD):

- `node scripts/build.ts` → 27 workspace packages, DSH `0.4.0-rc.2`, 11 client bundles.
- `node scripts/generate.ts --check` → 937 generated files match (27 plugins, 1 library).
- `tsc -p tsconfig.check.json --incremental false` → exit 0.
- `biome check .` → exit 0 (existing warnings/infos only; changed files clean).
- `node scripts/affected-tests.ts` → exit 0; 3,989 passed, 5 skipped; 305 test files passed, 1 skipped.
- `node scripts/validate-repo.ts` → 2,261 files, 27 plugin packages, no problems.
- `pnpm exec openspec validate add-automation-task-goals --strict` → valid.
- Goal-loop suites → 80 passed (runtime 54, pre-step 15, schedule-service 3, full-lifecycle 8; real-driver technical-pause and retryable-block across actual Host restarts, combined test ~10.18 s).
- Dependencies host/assets suites → 141 passed across 10 files.
- Generated `lib/**` hashes match the vendored setup copies for Goal-loop and Dependencies.

## Visible verification and GIF audit

No rendered session UI behavior was added or changed by this change: no client, locale, icon, label, control, or other rendered UI file changed; only Host lifecycle code, tests, generated/vendored output, and OpenSpec artifacts changed. The stock session goal state uses the existing UI. Task 3.6 visible GIF audit is therefore **N/A**, and no GIF artifact is required.

## Findings and closure

- Prior rounds' must-fix findings — technical-pause restart backoff, retryable-block restart backoff, fail-closed scheduled re-arm without durable classification, duplicate-guard lookup uncertainty, direct-message re-arm classification, count/citation corrections, proposal split wording — are closed and re-verified in the merged tree.
- Optional cleanup noted by the reviewer: `reviews/conformance.md` retained a pre-merge note that DSH remained rc.1 after the pre-merge auto-update revert. Repaired after the verdict in a reviews-only commit; it is delivery evidence and does not change implementation inputs, code, tests, gate results, or this verdict.

## Deferred items

- Spec sync into `openspec/specs/` and archive remain human-owned after implementation and review.
- Release/version bump follows the repository release workflow after merge.
- Same-repository concurrent-run exclusion for `target.kind = new` Dependencies tasks and a future explicit reminder/task policy remain deferred as recorded in `tasks.md`.

## Second merged-base addendum — PASS

- **Reviewer**: Subagent (`agent-32`, read-only fallback)
- **Session**: `agent-32`
- **Reviewed commit**: 5e0654c93
- **Verdict**: PASS — no must-fix or optional findings.
- `origin/main` advanced from `1b49ea8e2` to `84abd8170` (PR #116 `align-openspec-lifeline-dock`), adding only `openspec/changes/align-openspec-lifeline-dock/*` files (proposal, design, tasks, reviews, README, approved PNG). It merged cleanly in `0b9180690`; the conformance record was updated in `5e0654c93`.
- Diff `b6571fefb..5e0654c93` contains no changes to `packages/**`, `scripts/**`, `package.json`, `pnpm-lock.yaml`, `dsh.json`, `install.ps1`, or this change's `proposal.md`, `design.md`, or `specs/**`; only the unrelated OpenSpec proposal, review evidence, and tasks 3.5/3.6 checkboxes differ.
- Re-verified on `5e0654c93`: `node scripts/generate.ts --check` → 937 generated files match; `tsc -p tsconfig.check.json --incremental false` → exit 0; `node scripts/validate-repo.ts` → 2261 files, no problems; strict OpenSpec validation valid; `biome check .` → exit 0; `node scripts/affected-tests.ts` → exit 0 (3,989 passed, 5 skipped; 305 files passed, 1 skipped). The build recorded at `0b9180690` covers the identical implementation/package tree, and generated parity matches.
- Spec review remains PASS at `f5be11b9f`; lane-1 PASS at `3a37fc22c` and lane-2 PASS at `48a34c87b` remain current for unchanged branch files. All 19 requirements and 48 scenarios remain met; D7/GIF N/A is unchanged.
- This addendum supersedes `b6571fefb` as the current reviewed commit.
