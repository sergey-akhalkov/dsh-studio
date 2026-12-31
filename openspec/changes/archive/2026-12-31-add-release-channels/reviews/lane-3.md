# Lane 3 Review — installer default and explicit prerelease selection

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Session**: fresh subagent sessions per round (no UUID exposed)
- **Reviewed commit**: 650f7c96b (lane commits 681d1e169 and 650f7c96b)
- **Verdict**: PASS
- **Findings**: one round-1 must-fix finding closed; no findings in round 2

## Round history

| Round | Reviewed commit | Verdict | Must-fix findings and closure |
| --- | --- | --- | --- |
| 1 | 681d1e169 | FINDINGS | Coverage gaps: positive local prerelease scenarios used only `-DryRun`; explicit index prerelease only tested a mismatch; stable local checkout without selectors was not covered. Fixed in 650f7c96b: normal local prerelease installs verify installed version for both selectors; explicit `-SetupVersion` and commit-pinned `-SetupSpec` prerelease installs succeed; a separate stable local checkout fixture installs without selectors. |
| 2 | 650f7c96b | PASS | Fresh reviewer verified all three coverage closures and the install.ps1 behavior: default market selection filters prereleases before timestamp comparison, stable tag fallback remains, local prerelease without selection refuses before profile changes, explicit matching version/spec installs, and stable local checkout keeps its default path. No must-fix or optional findings. |

## Verification evidence

- `DSH_SKIP_UPDATE=1 pnpm validate:installer` — all steps passed, including:
  - `a prerelease local checkout requires explicit selection` (normal + dry-run refusals and successful installs with `-SetupVersion` and `-SetupSpec`);
  - `a stable local checkout keeps its default local installation path` (normal install and installed version check);
  - `the installed version is verified and a newer same-scope release updates` (newer alpha with high publish timestamp ignored by default; explicit RC pin and commit-pinned RC spec install);
  - existing legacy/below-floor/case-mismatch refusal cases remain green.

## Verdict

**PASS** (round 2, commit 650f7c96b). Task 3.1 is implemented and verified; task 3.2 is checked after this record.
