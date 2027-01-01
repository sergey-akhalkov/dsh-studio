# Tasks

## 1. Lane 1: CI validation policy

- [ ] 1.1 Replace the alpha-only test policy with a three-mode CI policy. In `scripts/test/release-ci-policy.test.ts`, first require `skip` for main-branch alpha/RC version transitions, `full` for stable version transitions and stable recovery dispatches, `affected` for pull requests, non-main or unchanged-version pushes, plain dispatches, and legacy or other prerelease versions, and fail-closed behavior for unreadable or invalid candidates; run `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-ci-policy.test.ts` and observe RED. Move `scripts/release-test-policy.ts` to `scripts/release-ci-policy.ts`, emit `validation_mode`, preserve CLI `GITHUB_OUTPUT` behavior, and remove the old policy and test files. Verify the same Vitest command passes, then do a bounded simplification pass over the new module and tests without changing behavior.
- [ ] 1.2 Run the independent lane review for Lane 1 after task 1.1 is green. The reviewer reads the lane diff, tests, command result, and applicable specs/design, checks paths outside the lane were not changed, and records PASS or must-fix findings; fix and re-review any findings before marking this complete.

## 2. Lane 2: Workflow routing and stable validation

- [ ] 2.1 Update the workflow tests first in `scripts/test/release-workflow.test.ts` to require a pre-validation `prepare` route, a skipped `validate` job for `skip`, the exact `gate` dependency and result combinations that permit publication, whole-suite Vitest and unconditional composition/installer for `full`, existing affected validation for `affected`, unchanged Hindsight checks on every route, and unchanged publish/release/stable-only closeout order; run `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-workflow.test.ts` and observe RED. Update `.github/workflows/release.yml` to emit the new mode, avoid DSH matrix resolution on `skip`, skip `validate`, gate fast releases safely, and run full stable validation; verify the same Vitest command passes. Do a bounded simplification pass over the workflow diff without changing required behavior.
- [ ] 2.2 Update `AGENTS.md` release, CI, and hard-rule guidance for the alpha/RC release-only route, retained RC Hindsight gate, full stable suite and unconditional installation exercises, and unchanged local preparation. Verify `pnpm exec biome check AGENTS.md` passes and inspect the diff against the delta specs.
- [ ] 2.3 Run the independent lane review for Lane 2 after tasks 2.1 and 2.2 are green. The reviewer reads the lane diff, tests, command results, and applicable specs/design, checks path boundaries, and records PASS or must-fix findings; fix and re-review any findings before marking this complete.

## 3. Serial integration and delivery

- [ ] 3.1 Run a bounded seam pass over the merged implementation diff to remove stale alpha-only comments or branches, duplicate policy statements, and obsolete references to `release-test-policy.ts`; verify with `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-ci-policy.test.ts scripts/test/release-workflow.test.ts` and `git diff --check`. Do not expand into unrelated refactoring.
- [ ] 3.2 Before final evidence, update the implementation branch from the current target branch and resolve any conflicts; rerun affected checks if the base or code changed. Verify with the target branch comparison and a clean merge result. Any later base or code change invalidates the review inputs and requires this update and the subsequent checks again.
- [ ] 3.3 Map every delta requirement and scenario, proposal goal, and design decision to code, test, or guidance evidence in `reviews/conformance.md` on the final tree; fix any gap before proceeding. Verify every row has concrete evidence and no requirement or scenario is missing.
- [ ] 3.4 Run the full affected-module gate with `DSH_SKIP_UPDATE=1 pnpm verify:changed` across the integrated tree; resolve failures and confirm the command exits successfully. Confirm no generated output drift remains with `git diff --exit-code` and `pnpm gen:check`.
- [ ] 3.5 Run the independent integration review over the combined implementation at the final reviewed commit against the delta specs and design, including confirmation that no visible interface or motion evidence applies; record the verdict and evidence in `reviews/integration-review.md`. Fix and rerun any must-fix findings before PASS. A base, code, requirement, design, or task change after PASS invalidates it.
- [ ] 3.6 After integration PASS, push the reviewed commit, open the implementation PR, and confirm it is mergeable with no merge conflicts; never merge it. If the target advanced or PR maintenance changes the base or code, return to task 3.2 and obtain a fresh integration PASS before updating or opening the PR. Verify with the PR mergeability state.

## Workflow follow-up

- Sync the accepted spec deltas during the archive workflow after the implementation is merged and released.
- Publish and verify the RC or stable release under the repository release policy; never merge the implementation or archive PR from an agent session.
