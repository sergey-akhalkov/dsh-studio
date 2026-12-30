# Lane 2 Review

- Lane: 2 — Dependencies goal-backed occurrence lifecycle (`packages/plugin-dependencies/**`, plus cross-plugin real-driver coverage in `packages/plugin-goal-loop/test/full-lifecycle.integration.test.ts`)
- Reviewer: Codex (fresh read-only subagents; preferred reviewer `subagent_codex`; prior sessions could not accept follow-ups, so repair rounds used fresh read-only Codex sessions)
- Redaction: no credentials, tokens, API keys, passwords, or secret values were present in the reviewed code or reviewer requests.
- Reviewed commits: `702f86737`, `6787fe5a6`, `0de9ed8c2`, `c974d18fb`, `b3ae89902`, `1813faca5`, `adf8521d0`, `bf02d30f3`, `48a34c87b`
- Verdict: PASS at `48a34c87b` for Dependencies production source and Dependencies tests; those files are unchanged on later commits through `644e75793` (verified by diff). Cross-plugin real-driver coverage in `packages/plugin-goal-loop/test/full-lifecycle.integration.test.ts` was extended afterward (`2a2ecb183` technical-pause restart, `a251da289` retryable-block restart) and is reviewed under lane 1 (`agent-31`, PASS at `3a37fc22c`) and the fresh integration review.
- Validation at `48a34c87b`: 196 tests passed across 12 files; root TypeScript check `tsc -p tsconfig.check.json --incremental false` passed; relevant Biome checks clean. Later cross-plugin lifecycle runs passed 8 full-lifecycle tests and the Dependencies host suite passed 128 tests across 9 files.

## Findings and closure

1. Finish replay reported admission-generated skipped occurrences as `already-finished`; current-process terminal goals escaped reconciliation; goal lookup failures were silent; real-driver coverage was missing.
   - Closure: unstarted skips return `no-started-occurrence` without outcome evidence; idle current-process terminal goals reconcile through the shared transition helper; Goal Service/Agent lookup/create failures log while admission stays successful; real-driver Dependencies tests exercise admitted normal round, technical pause recovery, owner Stop with interrupted replay, restart before interruption persistence from persisted owner Stop, and crash-before-result persistence replay.
2. Continuation lookup failure fell back to unsafe phase-only recovery; Dependencies duplicated the durable classifier and lifecycle transitions.
   - Closure: production shared `goalLoop.classify` + `continuation` contract used; persisted fallback fails closed; duplicate classifier removed; `sessionEnded`, `goalChanged`, and reconciliation share `shouldInterruptOccurrence` and `interruptedOccurrence`.
3. Foreign-goal matrix covered only paused; lifecycle assertions were too weak; remaining real-driver gaps.
   - Closure: foreign active/paused/blocked/validated-stop states all assert no creation/mutation and interruption of nonmatching occurrences; lifecycle test asserts started journal before round finish, `recorded: true` payload with occurrence identity and persisted terminal outcome, one standard round; crash/restart tests assert authoritative `already-finished` evidence and no repeated maintenance.
