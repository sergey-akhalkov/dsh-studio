# Lane 2 Review — CI test policy, Hindsight gate and publication

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Session**: fresh subagent sessions per round (no UUID exposed)
- **Reviewed commit**: c95c1cbde (lane commits a39e20aa0 and c95c1cbde; release-test-policy portion from 05f38d022)
- **Verdict**: PASS
- **Findings**: three round-1 must-fix findings closed; no must-fix or optional findings in round 2

## Round history

| Round | Reviewed commit | Verdict | Must-fix findings and closure |
| --- | --- | --- | --- |
| 1 | a39e20aa0 | FINDINGS | 1) Missing acceptance report returned `ok:true` before channel check; fixed in c95c1cbde: alpha missing report returns `interim:true`, RC/stable missing report refuses, tests cover all three. 2) New publication was allowed for legacy/invalid channels; fixed in c95c1cbde: unsupported-channel manual release refuses publication while unchanged/existing-tag history remains readable; contradictory test updated. 3) Coverage gaps: workflow test now checks channel-based prerelease flag selection, normal gate channel output, closeout skip/status and stable recovery; acceptance-gate test now uses a real commit message with the old trailer. |
| 2 | c95c1cbde | PASS | Fresh reviewer verified all three closures and confirmed tasks 2.1–2.3: affected-module Vitest skipped only for alpha; alpha blocked/invalid/missing report interim allowed, RC/stable blocked/missing refused; old commit trailer ignored; channel emitted by normal and all three stable recovery stages; prerelease flag for alpha/RC; closeout only stable with no status for prerelease and idempotent stable recovery. |

## Verification evidence

- `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-test-policy.test.ts scripts/test/hindsight-acceptance-gate.test.ts scripts/test/release-workflow.test.ts scripts/test/release-commit.test.ts scripts/test/release-recover.test.ts` — 129 tests passed.
- `scripts/test/release-workflow.test.ts` asserts `channel` gate output, alpha/RC `--prerelease` selection, stable normal publication, stable-only closeout condition and closeout statuses.
- `scripts/test/release-recover.test.ts` asserts `channel: stable` for publish, release and close-issues recovery while preserving idempotency.

## Verdict

**PASS** (round 2, commit c95c1cbde). Tasks 2.1–2.3 are implemented and verified; task 2.4 is checked after this record.
