# Design

## Context

See `proposal.md` for motivation. The base is fresh `origin/main` at `aba641f04` (`11.0.0-rc141`). Today `scripts/lib/release-test-policy.ts` treats several legacy `rc` spellings as RC, `scripts/release-prepare.ts` skips affected-module Vitest for RC, `scripts/check-hindsight-acceptance.ts` permits a blocked report only for an owner-requested interim RC, `.github/workflows/release.yml` runs issue closeout for every release, and `install.ps1:1109-1127` picks the newest market-index entry by publication time. The packaged OpenSpec guidance and fallback contract contain unconditional release/publication guards.

The approved outcome is the three-channel policy in `proposal.md`: agent-owned alpha and RC, owner-requested stable, with stable always derived from a verified RC. This design keeps the implementation narrow: it does not add a new tracking system, release branches, or automated prerelease metadata.

## Goals / Non-Goals

**Goals:**

- One strict channel classifier used by preparation, CI, acceptance gating and workflow publication.
- Alpha is a real test channel: static gate, skipped affected-module Vitest, blocked Hindsight acceptance allowed.
- RC is a fully verified candidate: full affected-module gate, passing Hindsight acceptance.
- Stable is owner-requested, preserves the RC's product content and is published as the normal release.
- Installer default and market latest stay stable; prereleases require explicit selection.
- Alpha and RC never close issues or satisfy OpenSpec delivery release.
- Guidance defers to the project policy instead of globally banning or globally allowing releases.

**Non-Goals:**

- Reworking the Hindsight owner-run acceptance task 5.2 or its manual resources.
- Owner-consent grants for remote PCs, WebAuthn approval or the machine-global `~/.dsh/AGENTS.md`.
- Parallel release trains, release branches or promoting an old RC after `main` changed.
- Supporting automated `Backlog-Release` trailers or recovery for alpha/RC; those stay stable-only.
- Changing DSH dependency version selection in `scripts/ci-versions.ts` or `scripts/update-dsh.ts`.

## Decisions

1. **One strict channel classifier.** Add `scripts/lib/release-channel.ts` with `releaseChannel(version)` and channel predicates. New publishable forms are exactly `^\d+\.\d+\.\d+$` (stable), `^\d+\.\d+\.\d+-rc\.[1-9]\d*$` (RC), and `^\d+\.\d+\.\d+-alpha\.[1-9]\d*$` (alpha). Legacy spellings such as `-rc141`, `-rc1`, `-RC.1` classify as `legacy` and are readable history only. `scripts/lib/release-test-policy.ts` becomes a thin consumer or is replaced; all callers use the classifier. Tests cover positive and rejected forms, including legacy history.

   Alternative considered: keep accepting several RC spellings and add alpha beside them. Rejected because transition rules and installer filtering need one unambiguous channel.

2. **Preparation validates channel and transition, then chooses the gate.** `scripts/release-prepare.ts` validates the target channel against the parent version and existing tags before writing versions:
   - alpha: same base increments `N` over the previous alpha (or starts at a fresh higher base); a defect return from RC uses the next unused alpha `N`;
   - RC: same base as the parent alpha or RC; from alpha it is a new RC number, from RC it must increment;
   - stable: same base as the parent RC and target equals that base;
   - legacy parent may transition only to a higher-base alpha, enabling the migration from `11.0.0-rc141` to `11.1.0-alpha.1`.

   Alpha runs `verify:changed:static`; RC and stable run `verify:changed`. The classifier is also used by `scripts/release-test-policy.ts` in CI so alpha alone gets `skip_tests=true`; RC and stable keep affected-module Vitest. Existing `release-prepare.test.ts`, `release-test-policy.test.ts` and `release-workflow.test.ts` fixtures are updated.

   Alternative considered: always run full tests for alpha too. Rejected because alpha exists to publish a testable build while work is unfinished; static gates still catch build, type, lint, generation and repo drift.

3. **Hindsight gate is channel-aware.** `scripts/check-hindsight-acceptance.ts` reads the checked-out `package.json` version. A blocked/invalid/missing acceptance report passes only when the channel is alpha, returning `{ ok: true, interim: true }` so callers still report "not an acceptance PASS". RC and stable return `{ ok: false }`. `isOwnerInterimRc` and the `Hindsight-Interim-Release: owner-requested` trailer are removed. `generate-market.ts` inherits the same behavior because it calls `verifyHindsightAcceptance()`. Tests cover alpha blocked, RC blocked, stable blocked, and that the old trailer no longer changes any result.

   Alternative considered: keep an owner trailer bypass for RC. Rejected because RC now means fully verified candidate.

4. **Workflow publishes prerelease status and skips closeout for prereleases.** `scripts/check-automated-release.ts` emits a `channel` output alongside `version` (classifier-derived), and the manual release path continues to publish a valid version-changing commit. `.github/workflows/release.yml`:
   - the versions job classifies the alpha test policy; affected Vitest is skipped only for alpha;
   - the release job passes `--prerelease` for alpha and RC, and uses the normal latest-eligible path for stable, including the existing generated-notes and v2.0.0 paths;
   - the `close-issues` job runs only when `gate` reports a stable channel; alpha and RC write no closeout comment and no closeout status.

   Automated `Backlog-Release` trailers, `release-commit.ts`, `release-notes.ts` and `release-recover.ts` remain stable-only. Alpha/RC use the manual `release:prepare` version-bump path already used by `rc139`/`rc141`. Workflow tests cover output wiring, prerelease flag, skipped closeout and the unchanged stable path.

   Alternative considered: extend automated release metadata and recovery to prereleases. Deferred: it adds a second metadata model without changing the owner's release policy.

5. **Installer defaults to stable; prerelease is explicit.** In `install.ps1`, when `-SetupVersion` is absent, filter market-index setup versions to stable versions before timestamp selection; the tag fallback already uses stable `vX.Y.Z` tags. An explicit `-SetupVersion` or commit-pinned `-SetupSpec` may select alpha/RC. Update `scripts/validate-installer.ts` fixtures: a newer prerelease must not be chosen by default, and an explicit prerelease pin still succeeds.

   Alternative considered: separate market indexes per channel. Rejected for this change; it would require Pages and all consumers to understand channels. Filtering at default selection is the smallest complete change.

6. **Guidance defers to project policy.** `packages/plugin-openspec/assets/guidance/delivery-guidance.md` and `archive-guidance.md` replace the unconditional release/direct-push prohibition with a reference to the repository's documented release-channel policy: alpha/RC allowed by policy are routine, stable releases and PR merge/auto-merge/sync/archive stay owner-owned, and prerelease does not satisfy the delivery release milestone. `src/host/rulebook.ts` summaries and their tests follow. `packages/plugin-working-principles/assets/working-principles/contract.md` changes "publication" to external publication outside the project's documented release flow. Because `delivery-guidance.md` is already 11263/11264 bytes and `contract.md` is 1836/1860 bytes, either the wording is tightened or the test budgets in `packages/plugin-openspec/test/budget.test.ts` / `packages/plugin-working-principles/test/budget.test.ts` are raised and updated; generated copies are refreshed only through `pnpm gen`/`pnpm build`.

7. **Migration and single-train boundary.** `11.0.0-rc141` is legacy history; no tags are renamed. The first release under the new format is `11.1.0-alpha.1`, which sorts above all `11.0.0-rc*` versions. `main` stays on the RC until the owner decides stable; the next base's alpha starts after that stable. `release:prepare` enforces that stable's parent is the same-base RC, so a moved `main` cannot silently promote an old RC. Supporting that case requires a future release-branch workflow, explicitly out of scope.

8. **No new live-test tracker or cryptographic owner proof.** RC readiness is enforced by the full gate, passing acceptance and the preparation transition guard; the agent's behavior rules enforce "all changes finalized and no live alpha test". A stable request is an owner instruction naming the version and RC; the agent verifies the RC lineage and product-content boundary. This is a behavior policy, not an adversarial authorization boundary.

## Risks / Trade-offs

- [Stable requested after `main` moved to a newer alpha] → `release:prepare` refuses; owner must wait or a future release-branch change is required.
- [Alpha visible in market index] → default installer filters stable; prerelease installs are explicit only; market UI filtering is not changed or verified here.
- [Legacy `-rc141` rejected by new validation] → allowed only as history; migration target `11.1.0-alpha.1` is a higher base; existing tags remain valid.
- [Old owner-requested trailer tests] → remove/replace `scripts/test/hindsight-acceptance-gate.test.ts` expectations and update release task text; CI no longer accepts an owner trailer bypass.
- [Guidance is packaged for other projects] → wording defers to each project's policy and grants nothing where no policy exists.
- [Workflow closeout status on skipped jobs] → close-issues job is conditionally skipped for prerelease; test that no `dsh-studio/closeout` status is recorded.
- [Installer fixture drift] → update `scripts/validate-installer.ts` prerelease cases and run the validator.
- [Branch protection or GitHub environment rules unknown] → direct release-commit push to `main` is the existing documented assumption; no protection settings are changed by this plan.

## Migration Plan

1. Land the classifier, preparation gate, acceptance gate, workflow, installer, guidance and tests in one change.
2. After review and merge, bump the first new release from legacy `11.0.0-rc141` to `11.1.0-alpha.1` using the manual `release:prepare` path; verify the alpha release is marked prerelease and closes no issues.
3. Continue alpha/RC releases autonomously; publish stable only after an explicit owner request naming the source RC.
4. Rollback: revert the change and its generated artifacts; no data migration or tag rewrite is required. Existing legacy tags and release notes remain untouched.

## Verification Plan

- Narrow tests: `scripts/test/release-channel.test.ts` (or extended `release-test-policy.test.ts`), `scripts/test/release-prepare.test.ts`, `scripts/test/release-workflow.test.ts`, `scripts/test/hindsight-acceptance-gate.test.ts`, `packages/plugin-openspec/test/rulebook.test.ts`, `skill-provider.test.ts`, `budget.test.ts`, `packages/plugin-working-principles/test/prompt.test.ts`, `budget.test.ts`.
- Static and generated checks: `pnpm gen`, `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`.
- Installer validator: `pnpm validate:installer` for default stable selection and explicit prerelease pin.
- Behavior scenarios: alpha with blocked acceptance passes; RC/stable with blocked acceptance fail; alpha skips affected Vitest and RC/stable run it; stable requires same-base RC; prerelease GitHub Release is marked prerelease; alpha/RC close no issues; installer default chooses stable.
