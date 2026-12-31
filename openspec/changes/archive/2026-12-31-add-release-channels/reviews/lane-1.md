# Lane 1 Review — release channel classification and preparation

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Session**: fresh subagent sessions per round (no UUID exposed)
- **Reviewed commit**: 7b5b46aff (lane commits 7b5b46aff, 05f38d022)
- **Verdict**: PASS
- **Findings**: three round-1 must-fix findings closed; no must-fix findings in round 2

## Round history

| Round | Reviewed commit | Verdict | Must-fix findings and closure |
| --- | --- | --- | --- |
| 1 | 05f38d022 | FINDINGS | 1) Legacy migration was too broad because legacy and stable shared a branch; fixed in 7b5b46aff by exact `11.0.0-rc141` -> `11.1.0-alpha.1` validation plus negative tests for another target base and legacy source. 2) Local tag existence was treated as published RC confirmation; fixed in 7b5b46aff by `git ls-remote --tags origin` lookup and remote/local commit equality plus absent, local-unpublished and published tests. 3) Root `package.json` conflict was ignored because working version preferred setup manifest; fixed in 7b5b46aff by root HEAD authority, working-version conflict detection across root/setup/packages before writes, partial-bump retry support and a root-conflict test. |
| 2 | 7b5b46aff | PASS | Same reviewer tool (fresh session) verified all three closures and that tasks 1.1–1.2 still satisfy strict classifier, static/full gates, `DSH_SKIP_UPDATE=1` stable gate, stable content equivalence, and retry-safe preparation. Optional suggestion only: add annotated-tag and local/remote mismatch test cases. |

## Verification evidence

- Narrow tests: `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-channel.test.ts scripts/test/release-test-policy.test.ts scripts/test/release-prepare.test.ts` — 43 tests passed (release-channel and release-prepare) and release-test-policy 13 tests passed in the combined lane run.
- Classifier tests cover strict alpha/rc/stable forms, rejected `alpha.0`/`rc.0`/legacy spellings and legacy-history classification.
- Preparation tests cover all allowed transitions, refusals, stable content equivalence, changed vendored runtime, unrelated lockfile content, DSH pin changes, automatic DSH update during the gate, generator/gate failure retries, partial bump retry and unrelated-file preservation.

## Verdict

**PASS** (round 2, commit 7b5b46aff). Tasks 1.1 and 1.2 are implemented and verified; task 1.3 is checked after this record.
