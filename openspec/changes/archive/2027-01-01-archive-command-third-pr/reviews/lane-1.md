# Lane Review — Lane 1 (archive guidance, skills, rulebook, command binding)

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Session**: fresh subagent sessions per round (no UUID exposed)
- **Scope**: tasks 1.1–1.3 against proposal, design, delta specs, approved prototype and current code
- **Final verdict**: PASS at `da300d47573b034e716abd6e77a6f7212c9139de`
- **Redaction**: reviewed inputs contained source, tests, planning artifacts and prototypes only; no credentials, tokens, keys or secret values were present

## Round history

| Round | Reviewed commit | Verdict | Findings and closure |
| --- | --- | --- | --- |
| 1 | `966a74507` | FINDINGS | 1) The task 1.3 test did not exercise the full Host lifecycle, per-session disposal, restoration of both sessions from logs, negative admission conditions, standalone archive skill intent, or absence of completion after archive move. Closed in `835c6db97` and `da300d475`: added a Host-listener lifecycle test across two workspaces (`agent/pre-step`, `tools/pre-execute`, `tools/result`, `agent/turn-stopping`, `agent/disposed`, unload + `rebuildFromAgents`), direct skill-intent recognition check, B workspace binding proof, stale PASS, plan digest mismatch and refreshed-merge admission checks, and archived-only non-binding after restart. 2) Old `Apply/Archive` blocking wording remained in delivery guidance and rulebook. Closed in `835c6db97`: replaced with managed Apply write wording and added negative assertions. 3) Missing/empty archive asset was reported as a delivered fallback and the default rulebook route could throw before registration. Closed in `835c6db97` and `da300d475`: `buildOpenSpecRulebook` rejects null/empty, route returns 503 JSON error for UI Retry, default load error is caught after route registration, and tests cover null, empty and 503 behavior. |
| 2 | `835c6db97` | FINDINGS | The Host lifecycle test lacked the stale-PASS case and the fresh-PASS-with-mismatched-digest case. Closed in `da300d475`: plan input changed → old PASS denies; fresh review record at the new plan with the old `mergeCommit` denies with `plan changed after merge`; recording the refreshed `mergeCommit` restores allow. Optional B isolation proof and default route error handling were also added. |
| 3 | `da300d475` | PASS | Must-fix findings closed; previous checks preserved; no new blocking issues and no false assumptions found. Optional suggestion: add a regression test for the default `loadArchiveGuidance()` error path; the explicit `null` 503 path is covered. |

## Reproduced full-lifecycle load scenario

Two interactive sessions in separate workspaces run the archive-command lifecycle through the Host-registered listeners:

- Session A in workspace A receives `/openspec-archive-change change-a` through `agent/pre-step`; session B in workspace B receives `/openspec-apply-change change-b`.
- A's spec writes are denied while its recorded plan PR is open, denied when its review PASS is stale after a plan edit, and denied with `plan changed after merge` when a fresh PASS names the old merge commit. Writing the refreshed merge commit for the current plan restores allow only with current PASS, merged plan PR and matching digest.
- B's spec writes are denied while B is unreviewed; B can write inside its own `change-b` directory, proving binding to workspace B rather than A.
- `tools/result` and `agent/turn-stopping` run for both sessions: A's current PASS emits no steering; B's pending review steers once.
- `agent/disposed` forgets only B; A keeps its gate. Host unload, then a new Host generation via `apply()`, rebuilds both sessions from their user-message logs and restores their bindings.
- Moving A's active change directory to `openspec/changes/archive/` clears A's binding on the next read and produces no completion claim; B stays bound and denied. A restarted Host neither restores A's binding nor binds a fresh `/openspec-archive-change change-a` for the archived-only change, and does not steer it.
- Standalone `skill` intent `openspec-archive-change` switches an Explore session to plan workflow state without any archive command text and grants no reviewer role or change binding.

## Test evidence

- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-openspec/test/budget.test.ts packages/plugin-openspec/test/skill-provider.test.ts`: 25 passed.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-openspec/test/rulebook.test.ts`: 10 passed.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-openspec/test/review-gate.test.ts packages/plugin-openspec/test/lifecycle.test.ts`: 40 passed.
- Combined lane 1 rerun after round 2 repairs: 75 passed across the four files (`review-gate.test.ts`, `rulebook.test.ts`, `budget.test.ts`, `skill-provider.test.ts`).

Reviewer checks were read-only and static; the lead ran tests. Full typecheck/build/gate run in the final serial group.
