# Conformance — add-release-channels

Implementation commit under review: `6bf9a6dbe` (plus lane commits `7b5b46aff`, `c95c1cbde`, `650f7c96b`, `6585867b6`). No visible UI behavior is changed; no GIF is applicable.

## Delta requirements and scenarios

### daily-release

| Requirement / scenario | Implementation and check evidence |
| --- | --- |
| Release channel formats — Strict alpha format | `scripts/lib/release-channel.ts` strict `alpha.N` regex; `scripts/test/release-channel.test.ts` classification cases. |
| Release channel formats — Strict RC format | `scripts/lib/release-channel.ts` strict `rc.N` regex; `scripts/test/release-channel.test.ts`. |
| Release channel formats — Legacy prerelease is history only | Legacy classification in `release-channel.ts`; rejected legacy publication in `scripts/test/release-commit.test.ts` and `release-prepare.test.ts` legacy tests. |
| Agent alpha and RC release authority — Optional alpha test release | `scripts/release-prepare.ts` alpha static gate; `scripts/test/release-prepare.test.ts` alpha gate and direct stable→rc tests; `AGENTS.md` §8. |
| Agent alpha and RC release authority — RC after finalized main and self-verification | `release-prepare.ts` rc transition and full gate; `scripts/test/release-prepare.test.ts` RC gate and transition tests; `AGENTS.md` §8. |
| Agent alpha and RC release authority — RC defect returns to the next candidate | `release-prepare.ts` rc→next-alpha and rc→next-rc transitions; `scripts/test/release-prepare.test.ts` "allows rc defect to return to the next alpha", next RC and direct RC defect tests. |
| Release channel transitions — Stable to first RC without alpha | `release-prepare.ts` stable→higher-base rc.1 branch; `release-prepare.test.ts` "allows stable to start a higher base rc.1 without alpha" and rc.2 refusal. |
| Release channel transitions — Alpha to first RC | `release-prepare.ts` max-RC tag calculation; `release-prepare.test.ts` "runs the full gate for rc". |
| Release channel transitions — RC defect returns to next alpha and next RC | `release-prepare.test.ts` defect alpha and next unused RC tests. |
| Release channel transitions — RC defect fix to next RC without alpha | `release-prepare.ts` next-unused-RC branch; `release-prepare.test.ts` "allows an rc defect fix to the next rc on the same base". |
| Release channel transitions — No higher-base prerelease before stable | `release-prepare.test.ts` refusal "higher-base alpha before stable" and "alpha to a different base". |
| Release channel transitions — Stable starts the next base | `release-prepare.test.ts` "allows stable to start a higher base alpha.1" and "allows stable to start a higher base rc.1 without alpha". |
| Release channel transitions — Legacy migration only | Exact `11.0.0-rc141 -> 11.1.0-alpha.1` branch and negative migration tests in `release-prepare.test.ts`. |
| Retry-safe release preparation — Generator failure then retry | `release-prepare.ts` HEAD-source transition and retry; `release-prepare.test.ts` "retries a generator failure with the same command and preserves unrelated files". |
| Retry-safe release preparation — Gate failure then retry | `release-prepare.ts` retry path; `release-prepare.test.ts` gate-failure retry test. |
| Retry-safe release preparation — Different working-tree target refused | `release-prepare.ts` working-version validation; `release-prepare.test.ts` conflicting working-tree and root-manifest tests. |
| Retry-safe release preparation — Stable retry after failure | `release-prepare.ts` retry detection and post-generation equivalence; `release-prepare.test.ts` stable retry tests. |
| Retry-safe release preparation — Change between stable attempts refused | `release-prepare.ts` transformed-RC-tag equivalence; `release-prepare.test.ts` vendored-runtime, lockfile and DSH-pin between-attempt tests. |
| Owner-requested stable release — Stable without owner request | Behavior policy in `AGENTS.md` §8 and guidance; `release-prepare.ts` requires `--from-rc`; no automatic stable producer exists. |
| Owner-requested stable release — Stable from the named RC | `release-prepare.ts` requires named same-base `--from-rc` and published tag; tests in `release-prepare.test.ts` stable gate, absent tag and different-base tag refusals. |
| Owner-requested stable release — No unrelated dependency update | `release-prepare.ts` transformed-tree equivalence and `DSH_SKIP_UPDATE=1`; `release-prepare.test.ts` changed DSH pin and automatic-update gate tests. |
| Owner-requested stable release — Missing or different RC refused | `release-prepare.test.ts` absent tag, unpublished tag, different-base RC and different-HEAD-RC refusals. |
| Owner-requested stable release — Changed product content refused | `release-prepare.ts` pre-bump and post-bump equivalence with only release notes and verified archive-only `openspec/` changes preserved (`archiveOnlyChange`); `release-prepare.test.ts` pre-bump product-change and non-archive `openspec/config.yaml` refusal tests. |
| Owner-requested stable release — Changed DSH pin refused | `release-prepare.test.ts` changed DSH pin between attempts and automatic gate update tests. |
| Owner-requested stable release — Changed vendored runtime refused | `release-prepare.test.ts` changed vendored runtime test; `release-prepare.ts` non-manifest path failure. |
| Owner-requested stable release — Unrelated lockfile content refused | `release-prepare.test.ts` unrelated lockfile content test; `transformLockfileText` equality. |
| Owner-requested stable release — Archive merged after RC before stable | `release-prepare.ts` `archiveOnlyChange` checks specs/archive edits and active-file deletions matched in an archived folder with exact `YYYY-MM-DD-<name>`; `release-prepare.test.ts` "accepts archive-only OpenSpec changes merged after the source rc" and "refuses deleting an active change when only a different archived change matches the suffix". |
| Owner-requested stable release — Non-archive OpenSpec change refused | `release-prepare.ts` rejects edits outside the archive-only boundary; `release-prepare.test.ts` "refuses non-archive OpenSpec changes merged after the source rc". |
| Owner-requested stable release — Normal regeneration accepted | `release-prepare.test.ts` "accepts normal stable regeneration with only version transforms and release notes". |
| Channel-specific release gates — Alpha with blocked acceptance | `scripts/check-hindsight-acceptance.ts` alpha interim branch; `scripts/test/hindsight-acceptance-gate.test.ts` blocked/malformed alpha and missing-report tests. |
| Channel-specific release gates — RC without interim exception refuses blocked acceptance | `scripts/check-hindsight-acceptance.ts` RC refusal unless the commit carries `Hindsight-Interim-Release: owner-requested`; `scripts/release-prepare.ts` RC full gate; `hindsight-acceptance-gate.test.ts` blocked RC; `release-test-policy.test.ts` RC skip_tests false. |
| Channel-specific release gates — Owner-requested interim RC with blocked acceptance | `scripts/check-hindsight-acceptance.ts` owner-requested interim RC branch validates every active/archived report and requires a structurally valid blocked report with no failed checks; `hindsight-acceptance-gate.test.ts` covers trailer allowed only for valid blocked RC, refused for failed/malformed/structurally invalid reports, stable and active-archive combinations. |
| Channel-specific release gates — Stable requires full verification | `scripts/check-hindsight-acceptance.ts` stable refusal; `scripts/release-prepare.ts` stable full gate with `DSH_SKIP_UPDATE=1`; tests in `release-prepare.test.ts` and `hindsight-acceptance-gate.test.ts`. |
| Prerelease publication status — Alpha or RC GitHub Release | `.github/workflows/release.yml` `--prerelease` selection for alpha/RC; `scripts/test/release-workflow.test.ts` assertions on `CHANNEL` and `PRERELEASE`. |
| Prerelease publication status — Stable GitHub Release | `.github/workflows/release.yml` normal latest-eligible path; `release-workflow.test.ts` normal release assertions. |
| CI-owned issue closure — Successful release closeout | `.github/workflows/release.yml` close-issues job guarded to stable; `scripts/test/release-workflow.test.ts` closeout assertions and `release-recover.test.ts` stable recovery tests. |
| CI-owned issue closure — Prerelease does not close issues | `close-issues` job `channel == 'stable'` condition; `release-workflow.test.ts` asserts the condition; no prerelease closeout path. |
| CI-owned issue closure — Stable recovery retains closeout | `scripts/release-recover.ts` emits `channel=stable`; `scripts/test/release-recover.test.ts` publish/release/close-issues output assertions and idempotency tests. |
| CI-owned issue closure — Publication fails | Existing closeout behavior retained; `release-workflow.test.ts` and `release-recover.test.ts` preserve failure path. |
| CI-owned issue closure — Closeout resumes after commenting | Existing idempotent closeout tests in `release-recover.test.ts` remain passing. |
| CI-owned issue closure — An issue is excluded before closeout | Existing closeout skip tests in `release-recover.test.ts` remain passing. |

### hindsight-memory

| Requirement / scenario | Implementation and check evidence |
| --- | --- |
| Live verification before release — Owner acceptance | Existing acceptance checks in `scripts/check-hindsight-acceptance.ts` pass-report path; `hindsight-acceptance-gate.test.ts` accepts real pass report. |
| Live verification before release — Failed candidate blocks publication | RC/stable refusal in `check-hindsight-acceptance.ts`; `hindsight-acceptance-gate.test.ts` failed/malformed/structurally invalid RC/stable, missing-report and active/archived report combination tests; owner-requested interim RC allows only a valid blocked report with no failed checks. |
| Live verification before release — Owner-requested interim RC with blocked acceptance | `check-hindsight-acceptance.ts` checks all reports before interim allowance, validates blocked kind/checks/summary and no failed statuses; `hindsight-acceptance-gate.test.ts` covers valid blocked RC with trailer, invalid/failed rejection and both active/archive orders; interim RC is not an acceptance pass or verified delivery RC. |
| Live verification before release — Alpha test release with blocked acceptance | Alpha interim return in `check-hindsight-acceptance.ts`; `hindsight-acceptance-gate.test.ts` alpha blocked, malformed and missing tests. |
| Live verification before release — Checks without a server | Existing unit tests remain passing; `hindsight-acceptance-gate.test.ts` validates reports without a server. |
| Exact upstream pin and update path — Pinned installation | No change to exact-pin behavior; existing repository validation and tests remain untouched. |
| Exact upstream pin and update path — Update release | Acceptance gate requires pass for ordinary RC/stable; alpha may publish with blocked/invalid/missing reports, while owner-requested interim RC may publish only with a valid blocked report (all reports checked, no failed checks) while Hindsight uses the old flow; interim RC does not complete verified delivery; `check-hindsight-acceptance.ts` and tests. |
| Exact upstream pin and update path — Alpha test update | Alpha path permits blocked acceptance and publishes a prerelease; `check-hindsight-acceptance.ts`, `hindsight-acceptance-gate.test.ts`, workflow prerelease tests. |
| Exact upstream pin and update path — No version drift | Existing exact-pin validation remains unchanged and `pnpm validate:repo` passes. |

### portable-setup

| Requirement / scenario | Implementation and check evidence |
| --- | --- |
| Explicit prerelease local checkout — Prerelease local checkout without parameters | `install.ps1` local checkout prerelease guard; `scripts/validate-installer.ts` step "a prerelease local checkout requires explicit selection" (normal and dry-run refusal, profile untouched). |
| Explicit prerelease local checkout — Explicit local prerelease selection | `install.ps1` matching `-SetupVersion` / explicit `-SetupSpec`; validator step installs 2.1.0-alpha.1 normally with both selectors and verifies installed version. |
| Explicit prerelease local checkout — Stable local checkout | `install.ps1` stable local branch; validator step "a stable local checkout keeps its default local installation path" verifies normal install and version 2.1.0. |
| Update by rerunning the installer — Newer release available | `install.ps1` default index selection; existing validator "the installed version is verified and a newer same-scope release updates" passes. |
| Update by rerunning the installer — Newer prerelease ignored by default | Stable filter before timestamp selection; validator market fixture includes newer `2.2.0-alpha.1` with high publish timestamp and default update still installs 2.0.1. |
| Update by rerunning the installer — Explicit prerelease pin | `install.ps1` explicit version/spec filter; validator adds successful `-SetupVersion 2.1.0-rc.1` and commit-pinned `-SetupSpec` RC installs. |
| Update by rerunning the installer — Refused 1.x rerun | Existing installer validator legacy refusal steps still pass. |
| Update by rerunning the installer — Already current | Existing validator matching/update steps still pass. |
| Update by rerunning the installer — Version mismatch after installation | Existing validator mismatch test still passes. |
| Update by rerunning the installer — Unresolvable release | Existing validator/tag fallback and no-index refusal behavior preserved; full `pnpm validate:installer` passes. |

### openspec-delivery-flow

| Requirement / scenario | Implementation and check evidence |
| --- | --- |
| Project release policy in packaged guidance — Project authorizes alpha and RC releases | `delivery-guidance.md` and `archive-guidance.md` policy wording: optional alpha testing, verified RC completion; `packages/plugin-openspec/test/budget.test.ts` and `skill-provider.test.ts` assertions. |
| Project release policy in packaged guidance — Project has no autonomous release policy | Guidance defers to project policy and grants nothing without one; wording assertions in `budget.test.ts`/`skill-provider.test.ts`. |
| Project release policy in packaged guidance — Owner-owned operations remain owner-owned | Delivery and archive guidance preserve owner merge/sync/archive/stable ownership; `skill-provider.test.ts`, `rulebook.test.ts`. |
| Project release policy in packaged guidance — Alpha does not satisfy delivery release | Delivery guidance says alpha test builds do not count as delivery release; `budget.test.ts` and `skill-provider.test.ts` assertions. |
| Project release policy in packaged guidance — Verified RC satisfies delivery release | Delivery and archive guidance say a verified RC completes agent delivery and counts as the delivery release; `budget.test.ts` and `skill-provider.test.ts` assertions. |
| Scope consent and approved plan — Approved plan | Existing guidance/tests preserved; `skill-provider.test.ts` and `rulebook.test.ts` pass. |
| Scope consent and approved plan — Authorized test release | Delivery guidance scope consent exception and `rulebook.ts` summaries; tests in `rulebook.test.ts` and `skill-provider.test.ts`. |
| Scope consent and approved plan — Material choice | Existing guidance wording and tests unchanged; lane 4 tests pass. |

### working-contract-fallback

| Requirement / scenario | Implementation and check evidence |
| --- | --- |
| Fallback safety rules — Unapproved scope expansion | `packages/plugin-working-principles/assets/working-principles/contract.md` external publication wording; `prompt.test.ts` carve-out test. |
| Fallback safety rules — Authorized test release | Contract authorizes optional alpha and final RC releases under project policy; `prompt.test.ts` assertion. |
| Fallback safety rules — Material ambiguity | Existing prompt test remains passing. |
| Fallback safety rules — Claim without evidence | Existing prompt test remains passing. |

## Proposal goals and design decisions

| Item | Evidence |
| --- | --- |
| Proposal: three channels and responsibility split | `AGENTS.md` §8; classifier and transition tests; delta daily-release. |
| Proposal: channel-specific gates | `release-prepare.ts`, `release-test-policy.ts`, `check-hindsight-acceptance.ts`; tests listed above. |
| Proposal: stable promotion preserves RC product content | `release-prepare.ts` transformed RC tag equality with preserved release notes and archive-only `openspec/` records; `release-prepare.test.ts` stable equivalence and post-RC archive tests. |
| Proposal: prerelease publication and stable-only closeout | `release.yml`, `check-automated-release.ts`, `release-recover.ts`; workflow/recovery tests. |
| Proposal: installer stable default and explicit prerelease | `install.ps1`; `validate-installer.ts` passing result. |
| Proposal: guidance defers to project policy | Guidance assets, rulebook and contract; lane 4 tests. |
| Proposal: migration `11.1.0-alpha.1` | Exact legacy migration branch and tests in `release-prepare.test.ts`. |
| Design decisions 1–8 | Implemented respectively by strict classifier, prepared transition/equivalence/retry, Hindsight gate, workflow/recovery channel, installer filter/guard, guidance/contract, legacy/single-train boundary, and policy-level owner request without new tracker. Covered by the tests and validator above. |
| No visible UI behavior / no GIF | Plan and implementation change only release policy, scripts, workflow, installer and packaged guidance; no UI surface changed. |

## Verification status

- Lane 1: 43 tests passed (`release-channel`, `release-prepare`) plus 13 `release-test-policy` tests in combined run; lane review PASS at `7b5b46aff`.
- Lane 2: 129 tests passed (`release-test-policy`, `hindsight-acceptance-gate`, `release-workflow`, `release-commit`, `release-recover`); lane review PASS at `c95c1cbde`.
- Lane 3: `DSH_SKIP_UPDATE=1 pnpm validate:installer` passed all steps; lane review PASS at `650f7c96b`.
- Lane 4: 48 tests passed; `pnpm validate:repo` passed; lane review PASS at `6585867b6`.
- Seam pass: 10 test files, 126 tests passed; recorded in `integration-review.md`.
- Generated/build: `pnpm gen`, `pnpm build`, `pnpm gen:check` passed after refreshing generated outputs.
