# Design

## Context

See `proposal.md` for motivation. The base is fresh `origin/main` at `aba641f04` (`11.0.0-rc141`). Today `scripts/lib/release-test-policy.ts` treats several legacy `rc` spellings as RC, `scripts/release-prepare.ts` skips affected-module Vitest for RC, `scripts/check-hindsight-acceptance.ts` permits a blocked report only for an owner-requested interim RC, `.github/workflows/release.yml` runs issue closeout for every release, and `install.ps1:1109-1127` picks the newest market-index entry by publication time. The packaged OpenSpec guidance and fallback contract contain unconditional release/publication guards.

The approved outcome is the three-channel policy in `proposal.md`: agent-owned alpha and RC, owner-requested stable, with stable always derived from a verified RC. This design keeps the implementation narrow: it does not add a new tracking system, release branches, or automated prerelease metadata.

## Goals / Non-Goals

**Goals:**

- One strict channel classifier used by preparation, CI, acceptance gating and workflow publication.
- Alpha is an optional internal agent test channel: static gate, skipped affected-module Vitest, blocked Hindsight acceptance allowed; it is used only when a deployed test build is needed.
- RC is the agent's final delivery release: full affected-module gate and passing Hindsight acceptance; the agent's work ends at that verified RC. While Hindsight uses the old flow, an owner-requested interim RC commit carrying the explicit trailer may publish with a blocked report as an interim prerelease, but it is not an acceptance pass or verified delivery RC and does not complete delivery; stable still requires a passing report.
- Stable is owner-requested, preserves the RC's product content and is published as the normal release.
- Installer default and market latest stay stable; prereleases require explicit selection.
- Alpha and RC never close issues; alpha never satisfies OpenSpec delivery release, while a verified RC completes agent delivery and satisfies it.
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

2. **Preparation validates the full transition table, then chooses the gate.** `scripts/release-prepare.ts` validates the target channel and transition before writing versions:

   | Current version on main | Allowed next release |
   | --- | --- |
   | stable `X0.Y0.Z0` | `alpha.1` or `rc.1` of a strictly higher base `X.Y.Z` (new train; alpha is optional) |
   | `alpha.N(B)` | `alpha.N+1(B)`, or the next unused same-base RC (`rc.1` if no RC exists for `B`) when main is finalized |
   | `rc.N(B)` | stable `B` only on owner request, or the next unused same-base `alpha` or `rc` after a defect |
   | legacy `11.0.0-rc141` | `11.1.0-alpha.1` only as the migration path |

   Higher-base alpha/RC before stable and alpha or RC to a different base are refused. Stable can start the next base directly at `rc.1` or `alpha.1`; RC defect fixes can publish the next unused `rc.N` directly or optionally publish an alpha first when a live test build is needed. The alpha and RC counters for one base are never reset. For stable, `--from-rc <tag>` must resolve a published tag for the named same-base RC; before the bump the tree may differ from that tag only in `release-notes/` and archive-only OpenSpec changes: additions or edits under `openspec/specs/` or `openspec/changes/archive/`, and deletions from `openspec/changes/<name>/` matched by the same relative file in `openspec/changes/archive/<YYYY-MM-DD>-<name>/` with the exact change name after the date prefix. After the bump and gate, the working tree must equal the RC tag tree after only the deterministic version transforms plus those preserved changes (decision below). The stable gate runs with `DSH_SKIP_UPDATE=1` so `pretypecheck`/`prebuild` cannot refresh DSH pins; any DSH pin or non-internal dependency change against the RC tag fails promotion. Tests cover every allowed transition, missing/different/unpublished RC, changed product source, changed DSH pins and an attempted automatic update.

   Stable content equality is checked by equivalence with a narrow preserved-records exception: take the committed RC tag tree, apply the same deterministic version transforms that the stable bump performs (`transformManifestText`, `transformLockfileText`, generated setup version references), and require the working tree to be byte-identical to that transformed tree, except for `release-notes/` and archive-only OpenSpec changes: additions or edits under `openspec/specs/` or `openspec/changes/archive/`, and deletions from `openspec/changes/<name>/` matched by the same relative file in an archived `<YYYY-MM-DD>-<name>/` folder whose exact change name equals `<name>`. Other edits under `openspec/` (such as `openspec/config.yaml` or an active change) are refused. OpenSpec archive records are specs, proposals and review metadata, never product code, so an archive PR merged after the verified RC does not block a later owner-requested stable while the RC product tree stays exact. This still rejects any product source change, any vendored runtime change under `packages/setup/node_modules` and any unrelated lockfile content even though those paths are regenerated during the bump. Tests include a positive normal regeneration, an accepted post-RC archive-only change (archived proposal plus synced spec), a refused non-archive `openspec/config.yaml` edit, a refused active-change deletion matched only by a different archived change with the same suffix, a changed vendored runtime file, unrelated lockfile content and a changed DSH pin, all after the bump.

   Preparation is retry-safe and never resets user changes. The transition source is the committed `HEAD` manifest, not the working tree. The first attempt (working-tree version equals `HEAD`) keeps the pre-bump tree check against the RC tag. A retry is detected when the working tree already carries the requested target; it skips the pre-bump check, validates the transition from `HEAD`, reapplies only deterministic version transforms and reruns generation and gate. Partial generated files are an allowed intermediate state only until generation succeeds: once generation succeeds, the final equivalence check against the transformed RC tag tree MUST pass before the gate continues, so a vendored runtime change or unrelated lockfile content introduced between attempts is refused. A generator failure leaves a retryable intermediate state; a gate failure leaves the completed generated tree and remains retryable for the same `--from-rc`. A working-tree version different from both `HEAD` and the requested target is refused without writing. Unrelated working-tree files are never reverted or stashed. Tests cover stable first-attempt generator failure and gate failure, successful same-command retries with the same `--from-rc`, changed vendored runtime between attempts, unrelated lockfile content between attempts, and preservation of an unrelated user file.

   Alpha runs `verify:changed:static`; RC and stable run `verify:changed`. The classifier is also used by `scripts/release-test-policy.ts` in CI so alpha alone gets `skip_tests=true`; RC and stable keep affected-module Vitest. Existing `release-prepare.test.ts`, `release-test-policy.test.ts` and `release-workflow.test.ts` fixtures are updated.

   Alternative considered: always run full tests for alpha too. Rejected because alpha exists to publish a testable build while work is unfinished; static gates still catch build, type, lint, generation and repo drift.

3. **Hindsight gate is channel-aware.** `scripts/check-hindsight-acceptance.ts` reads the checked-out `package.json` version. Alpha may publish with a blocked/invalid/missing report, returning `{ ok: true, interim: true }` so callers still report "not an acceptance PASS". RC and stable normally require a passing report; while Hindsight uses the old flow, an explicit owner-requested interim RC commit carrying `Hindsight-Interim-Release: owner-requested` may publish only with a structurally valid blocked report (kind, checks, no failed statuses, consistent zero-failed summary) and is not an acceptance pass or verified delivery RC. All active and archived reports are checked before any interim allowance; failed/malformed reports and stable stay blocked. `generate-market.ts` inherits the same behavior because it calls `verifyHindsightAcceptance()`. Tests cover alpha blocked, RC blocked with and without the owner-requested trailer, failed/blocked-summary RC with trailer, structurally invalid blocked reports, active/archived report combinations in both orders, stable blocked, and malformed RC with trailer.

   Alternative considered: keep the old unconditional owner-trailer bypass for any RC report. Rejected: only a structurally valid blocked report with no failed checks qualifies, all reports are checked, and stable/failed/malformed cases stay blocked.

4. **Workflow publishes prerelease status and skips closeout for prereleases.** `scripts/check-automated-release.ts` and `scripts/release-recover.ts` emit the same classifier-derived `channel` output alongside `version`, so the gate exposes one channel for both normal pushes and verified recovery dispatches. The manual release path continues to publish a valid version-changing commit; recovery stays stable-only because prerelease recovery is out of scope. `.github/workflows/release.yml`:
   - the versions job classifies the alpha test policy; affected Vitest is skipped only for alpha;
   - the release job passes `--prerelease` for alpha and RC, and uses the normal latest-eligible path for stable, including the existing generated-notes and v2.0.0 paths;
   - the `close-issues` job runs only when `gate` reports a stable channel; alpha and RC write no closeout comment and no closeout status; a recovered stable `publish`, `release` or `close-issues` dispatch retains stable channel and the existing idempotent closeout behavior.

   Automated `Backlog-Release` trailers, `release-commit.ts`, `release-notes.ts` and `release-recover.ts` remain stable-only. Alpha/RC use the manual `release:prepare` version-bump path already used by `rc139`/`rc141`. Workflow tests cover output wiring, prerelease flag, skipped closeout and the unchanged stable path.

   Alternative considered: extend automated release metadata and recovery to prereleases. Deferred: it adds a second metadata model without changing the owner's release policy.

5. **Installer defaults to stable; prerelease is explicit.** In `install.ps1`, when `-SetupVersion` is absent, filter market-index setup versions to stable versions before timestamp selection; the tag fallback already uses stable `vX.Y.Z` tags. A local checkout with an alpha/RC version is refused without explicit selection; `-SetupSpec <path>` or a matching explicit `-SetupVersion` installs it. A local stable checkout keeps its existing default local development path. Update `scripts/validate-installer.ts` fixtures: a newer published prerelease must not be chosen by default, an alpha/RC local checkout without parameters refuses before touching the profile, explicit local prerelease selection succeeds, and stable local checkout still works.

   Alternative considered: separate market indexes per channel. Rejected for this change; it would require Pages and all consumers to understand channels. Filtering at default selection is the smallest complete change.

6. **Guidance defers to project policy.** `packages/plugin-openspec/assets/guidance/delivery-guidance.md` and `archive-guidance.md` replace the unconditional release/direct-push prohibition with a reference to the repository's documented release-channel policy: alpha is an optional internal test build, a verified RC completes the agent's delivery work and counts as the delivery release, stable releases and PR merge/auto-merge/sync/archive stay owner-owned. `src/host/rulebook.ts` summaries and their tests follow. `packages/plugin-working-principles/assets/working-principles/contract.md` changes "publication" to external publication outside the project's documented release flow and marks optional alpha and final RC releases as authorized work. Because `delivery-guidance.md` has a fixed byte budget and `contract.md` is close to its budget, wording is tightened or the test budgets in `packages/plugin-openspec/test/budget.test.ts` / `packages/plugin-working-principles/test/budget.test.ts` are raised with the measured limit; generated copies are refreshed only through `pnpm gen`/`pnpm build`.

7. **Migration and single-train boundary.** `11.0.0-rc141` is legacy history; no tags are renamed. The first release under the new format is `11.1.0-alpha.1`, which sorts above all `11.0.0-rc*` versions. A verified RC ends the agent's delivery work; `main` stays on the RC until the owner decides stable, and the transition table forbids a higher-base prerelease while that RC is pending. The legacy row is the only migration exception. Supporting promotion of an old RC after `main` moved requires a future release-branch workflow, explicitly out of scope.

8. **No new live-test tracker or cryptographic owner proof.** RC readiness is enforced by the full gate, passing acceptance and the preparation transition guard; the agent's behavior rules enforce "all changes finalized and no live alpha test" and make the verified RC its delivery endpoint. A stable request is an owner instruction naming the version and RC; the stable check verifies the published RC tag and allows only the metadata/product-content delta described in decision 2. This is a behavior policy, not an adversarial authorization boundary.

## Risks / Trade-offs

- [Stable requested after `main` moved to a newer alpha] → `release:prepare` refuses; owner must wait or a future release-branch change is required.
- [Automatic DSH update runs during stable promotion] → the stable gate runs with `DSH_SKIP_UPDATE=1` and the post-gate diff against the RC tag rejects any DSH pin or non-internal dependency change.
- [Stable preparation changes product source] → the pre- and post-bump diff checks against the named published RC tag fail before commit.
- [Preparation fails after writing versions] → transitions use committed HEAD as the source and the same command is idempotently retryable; no reset or stash is performed.
- [Alpha visible in market index] → default installer filters stable; prerelease installs are explicit only; market UI filtering is not changed or verified here.
- [Legacy `-rc141` rejected by new validation] → allowed only as history; migration target `11.1.0-alpha.1` is a higher base; existing tags remain valid.
- [Owner-requested interim RC exception] → only a structurally valid blocked report with no failed checks qualifies for an explicitly marked interim RC while Hindsight uses the old flow; all active and archived reports are checked; failed/malformed reports and stable stay blocked. The interim RC is not a verified delivery RC and does not complete delivery. Tests cover it; remove when Hindsight migrates to the new flow.
- [Guidance is packaged for other projects] → wording defers to each project's policy and grants nothing where no policy exists.
- [Workflow closeout status on skipped jobs] → close-issues job is conditionally skipped for prerelease; test that no `dsh-studio/closeout` status is recorded.
- [Installer fixture drift] → update `scripts/validate-installer.ts` prerelease cases and run the validator.
- [Branch protection or GitHub environment rules unknown] → direct release-commit push to `main` is the existing documented assumption; no protection settings are changed by this plan.
- [Recovery dispatch has no channel] → `release-recover.ts` emits `channel=stable` for the stable-only recovery path and tests cover each resume stage.

## Migration Plan

1. Land the classifier, preparation gate, acceptance gate, workflow, installer, guidance and tests in one change.
2. After review and merge, bump the first new release from legacy `11.0.0-rc141` to `11.1.0-alpha.1` using the manual `release:prepare` path; verify the alpha release is marked prerelease and closes no issues.
3. Continue optional alpha and final RC releases autonomously; a verified RC ends the agent's delivery work. Publish stable only after an explicit owner request naming the source RC.
4. Rollback: revert the change and its generated artifacts; no data migration or tag rewrite is required. Existing legacy tags and release notes remain untouched.

## Verification Plan

- Narrow tests: `scripts/test/release-channel.test.ts` (or extended `release-test-policy.test.ts`), `scripts/test/release-prepare.test.ts`, `scripts/test/release-workflow.test.ts`, `scripts/test/hindsight-acceptance-gate.test.ts`, `packages/plugin-openspec/test/rulebook.test.ts`, `skill-provider.test.ts`, `budget.test.ts`, `packages/plugin-working-principles/test/prompt.test.ts`, `budget.test.ts`.
- Static and generated checks: `pnpm gen`, `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`.
- Installer validator: `pnpm validate:installer` for default stable selection and explicit prerelease pin.
- Behavior scenarios: alpha with blocked acceptance passes; RC with blocked acceptance fails unless the commit carries the explicit owner-requested interim trailer and the report is structurally valid with no failed checks; structurally invalid/failed reports and stable with blocked acceptance fail even with the trailer; all active/archived reports are checked; interim RC does not complete verified delivery; alpha skips affected Vitest and RC/stable run it; stable requires same-base RC; stable starts a higher base at rc.1 or alpha.1; an RC defect fix may go to the next rc without alpha; prerelease GitHub Release is marked prerelease; alpha/RC close no issues; installer default chooses stable.
- Stable recovery scenarios: `workflow_dispatch` for `publish`, `release` and `close-issues` emits `channel=stable` and still closes eligible issues once.
- Stable promotion scenarios: missing or different RC refused; changed product source refused; changed DSH pin refused; deterministic version-transform-only stable bump accepted; every transition-table row accepted or refused as specified.
- Retry scenarios: stable generator failure then same-`--from-rc` retry succeeds; stable gate failure then retry succeeds; changed vendored runtime or unrelated lockfile content between attempts refuses; unrelated working-tree file preserved; a different working-tree version refuses without writes.
