# Conformance — fast-prerelease-ci

- **Change**: `fast-prerelease-ci`
- **Tree**: implementation branch `implement-fast-prerelease-ci`, code head `922d7b5b3` with integration bookkeeping through `a236bd814`
- **Scope**: delta specs for `daily-release`, `plugin-market`, and `portable-setup`; proposal outcomes; design decisions
- **Visible interface**: not applicable — CI and documentation only

## Daily release

| Requirement / scenario | Evidence | Status |
| --- | --- | --- |
| Release-only CI validation for prereleases — Alpha release skips validation | `scripts/release-ci-policy.ts:131-138` returns `skip` for alpha push; `.github/workflows/release.yml:27-77` classifies before matrix lookup and skips `validate`; `scripts/test/release-ci-policy.test.ts:55`; `scripts/test/release-workflow.test.ts:321-344` | met |
| RC release skips validation | Same policy branch handles `alpha` and `rc`; same workflow and tests | met |
| Pull request with a prerelease version validates | `scripts/release-ci-policy.ts:95-96` returns `affected` before git inspection; `scripts/test/release-ci-policy.test.ts:98-112` | met |
| Ordinary push with an unchanged prerelease version validates | `scripts/release-ci-policy.ts:127-129` returns `affected` when version equals parent; `scripts/test/release-ci-policy.test.ts:77-96` includes alpha/RC/stable unchanged cases | met |
| Legacy or other prerelease version validates | `scripts/release-ci-policy.ts:130-138` only alpha/RC selects `skip`; `scripts/test/release-ci-policy.test.ts:77-96` covers legacy, beta, malformed channel, invalid zero prerelease | met |
| Manual validation dispatch validates | `scripts/release-ci-policy.ts:87-90` returns `affected` without `resume_sha`; `scripts/test/release-ci-policy.test.ts:98-112` | met |
| Classification failure fails closed | `scripts/release-ci-policy.ts:81-125` fails unreadable/invalid candidate, manifest, parent, semver; `.github/workflows/release.yml:179-185` rejects failed prepare; `scripts/test/release-ci-policy.test.ts:137-182`; `scripts/test/release-workflow.test.ts:346-352` | met |
| Full validation for stable releases — Version-only stable release runs the full suite | `scripts/release-ci-policy.ts:135-137` returns `full`; `.github/workflows/release.yml:149-151` runs `pnpm test`; `scripts/test/release-ci-policy.test.ts:67-75`; `scripts/test/release-workflow.test.ts:364-387` | met |
| Stable release runs installation exercises | `.github/workflows/release.yml:156-164` runs composition and installer when mode is `full` regardless of affected output; `scripts/test/release-workflow.test.ts:364-387` asserts the exact conditions | met |
| Stable validation failure blocks publication | `.github/workflows/release.yml:171-186` admits non-skip only with `validate.result == 'success'`; `.github/workflows/release.yml:248-250` publishes only from a successful gate; `scripts/test/release-workflow.test.ts:346-352` pins the exact allowlist | met |
| Stable recovery runs full validation | `scripts/release-ci-policy.ts:140-141` returns `full` for stable recovery dispatch; `scripts/test/release-ci-policy.test.ts:114-122`; same workflow gate allowlist | met |
| Stable version without a bump is not a release | `scripts/release-ci-policy.ts:127-129`; `scripts/test/release-ci-policy.test.ts:77-96` includes unchanged stable; normal affected route and gate tag/version checks remain | met |
| Local release preparation gates — Alpha local preparation | `scripts/release-prepare.ts:389-394` still selects `verify:changed:static` and skips affected-module Vitest; `scripts/test/release-prepare.test.ts:235-243` | met |
| RC local preparation | `scripts/release-prepare.ts:394-408` still selects `verify:changed`; `scripts/test/release-prepare.test.ts:245-253` | met |
| Stable local preparation | `scripts/release-prepare.ts:394-408` still selects `verify:changed` with `DSH_SKIP_UPDATE=1`; `scripts/test/release-prepare.test.ts:255-267` | met |
| Channel-specific release gates — Alpha with blocked acceptance | `.github/workflows/release.yml:231-232` keeps `check-hindsight-acceptance.ts` unconditional in gate; `scripts/check-hindsight-acceptance.ts:182-226` retains alpha interim allowance | met |
| Release-only RC applies Hindsight acceptance | `.github/workflows/release.yml:171-186` fast route and `:231-232` unconditional Hindsight check; `scripts/test/release-workflow.test.ts:354-362`; policy/generator unchanged | met |
| RC without interim exception refuses blocked acceptance | `scripts/check-hindsight-acceptance.ts:182-226` and existing `scripts/test/hindsight-acceptance-gate.test.ts` unchanged; workflow still invokes it before publish | met |
| Owner-requested interim RC with blocked acceptance | `scripts/check-hindsight-acceptance.ts:103-114,199-224`; existing `scripts/test/hindsight-acceptance-gate.test.ts` unchanged | met |
| Stable requires full verification | `.github/workflows/release.yml:149-164,171-186,231-232`; `scripts/test/release-workflow.test.ts:346-352`; `scripts/check-hindsight-acceptance.ts:182-226` | met |

## Plugin market

| Requirement / scenario | Evidence | Status |
| --- | --- | --- |
| Publication gate — Failed validation | `.github/workflows/release.yml:171-186,248-250` blocks publish unless the route succeeds; `scripts/test/release-workflow.test.ts:346-352`; publish ordering remains `:129-151` | met |
| Release-only prerelease publication | `.github/workflows/release.yml:181` admits skip/skipped fast route; publish job remains unchanged `:248-295`; `scripts/test/release-workflow.test.ts:321-362`; generator still validates format/immutable pins | met |
| Failed prerelease gate | `.github/workflows/release.yml:181-185` only admits skip/skipped; `:231-232` Hindsight failure fails gate; `scripts/test/release-workflow.test.ts:346-354`; publish needs successful gate | met |
| Successful release | `.github/workflows/release.yml:149-164,171-186,248-295` full validation then gate then atomic Pages deploy; `scripts/test/release-workflow.test.ts:170-221,346-387` | met |
| GitHub Release publication — Successful release | `.github/workflows/release.yml:322-368` creates Release only after publish; `scripts/test/release-workflow.test.ts:103-125,129-151,223-245` | met |
| Successful prerelease release | `.github/workflows/release.yml:347-349` adds `--prerelease`; manual notes path `:366-367`; `scripts/test/release-workflow.test.ts:103-125`; fast route `:181` | met |
| Successful manual release | `.github/workflows/release.yml:366-367` keeps generated notes; `scripts/test/release-workflow.test.ts:103-125,223-245` | met |
| First release includes the migration note | `.github/workflows/release.yml:355-358` preserves `v2.0.0` note concatenation; existing release tests unchanged | met |
| Failed validation | `.github/workflows/release.yml:171-186,323-328,346-368`; `scripts/test/release-workflow.test.ts:129-151,346-352` | met |
| Failed prerelease gate | `.github/workflows/release.yml:171-186,231-232,248-250,322-323`; `scripts/test/release-workflow.test.ts:346-354` | met |
| Failed Pages deployment | `.github/workflows/release.yml:323-328` requires publish success; `scripts/test/release-workflow.test.ts:129-151,179-221`; Pages deploy remains last | met |
| Rerun with an existing Release | `.github/workflows/release.yml:350-354` preserves existing-Release no-op/draft refusal; `scripts/test/release-workflow.test.ts:223-245` | met |

## Portable setup

| Requirement / scenario | Evidence | Status |
| --- | --- | --- |
| Prebuilt distribution — Git installation without build approval | Published manifests still reject install-time scripts in `scripts/lib/manifest.ts:3-4,50-51`; install paths unchanged; stable validation runs `pnpm validate:repo` at `.github/workflows/release.yml:153-154` | met |
| Reproducible published runtime | Stable `full` route runs build and drift rejection at `.github/workflows/release.yml:127-134`; `scripts/test/release-workflow.test.ts:346-352,364-387`; fast route skips it at `:75-77` | met |
| Prerelease publishes committed runtime | `.github/workflows/release.yml:75-77` skips entire validate on `skip`; `scripts/test/release-workflow.test.ts:321-344`; publication reads committed packages | met |
| Build-script rejection | `scripts/lib/manifest.ts:3-4,50-51` unchanged; stable `validate:repo` remains unconditional in validate route (`release.yml:153-154`); existing repository tests cover it | met |
| Dependency-contained plugins — Fresh profile | Generated setup dependency containment unchanged in `scripts/lib/generate.ts:152-187`; `pnpm validate:composition` covers fresh profile on stable/full and affected setup (`release.yml:156-158`) | met |
| Missing dependency detection | `scripts/lib/generate.ts:212-249` checks missing/exact/runtime dependencies; stable validation runs `pnpm gen:check` and `pnpm validate:repo` (`release.yml:133-134,153-154`); fast route skips validate (`:75-77`) | met |
| Self-contained git installation | Vendored setup generation and manifests unchanged; `scripts/test/setup-vendored-import.test.ts` runs in the affected gate | met |
| Harness-provided adapter target | Generator exclusion of Harness-provided adapters unchanged; existing `scripts/test/fragments.test.ts` / `validate-composition-defaults.test.ts` in affected gate | met |
| Harness-provided preset declaration | Existing read-only preset composition unchanged; existing composition/default tests in affected gate | met |
| Prerelease skips dependency validation | `.github/workflows/release.yml:75-77` skips validate; `scripts/test/release-workflow.test.ts:321-344`; committed manifests remain package inputs | met |
| Generated composition patch — Regeneration | `scripts/lib/generate.ts` generator unchanged; stable validation runs generation check at `.github/workflows/release.yml:133-134`; full stable route enforced by gate/test `:346-352,364-387` | met |
| Prerelease preserves committed patch | `.github/workflows/release.yml:75-77` skips gen check; committed patch remains distribution input; `scripts/test/release-workflow.test.ts:321-344` | met |
| Compatibility declaration and release gate — Unsupported runtime | `install.ps1:1274-1275` still enforces `$DshEngineRange`; unchanged installer behavior and tests | met |
| Composition validation | `.github/workflows/release.yml:156-158` runs composition for full stable even with no affected inputs; `scripts/test/release-workflow.test.ts:364-387` | met |
| Installer preflight | `install.ps1:191,1274-1275` enforces the open floor and reports the range/action; `scripts/validate-installer.ts:2966-3013` exercises below-floor refusal, checks the range and `Update DeepSeek Harness`, and verifies no plan or home change; stable workflow invokes `pnpm validate:installer` at `.github/workflows/release.yml:160-164` (not an affected-Vitest check) | met |
| In-range prerelease accepted | `install.ps1:191,1274-1275`; `scripts/validate-installer.ts:2932-2964` runs an unlisted newer prerelease and expects success plus `Dry run: no changes were made`; stable workflow invokes it at `.github/workflows/release.yml:160-164` | met |
| Below the floor rejected | `install.ps1:191,1274-1275`; `scripts/validate-installer.ts:2966-3013` checks below-floor versions and reports the range with the next action before any profile change; stable workflow invokes it at `.github/workflows/release.yml:160-164` | met |
| Newer than the floor accepted | `install.ps1:191` and open-floor `dsh.json`; `scripts/validate-installer.ts:2932-2964` verifies `0.4.0-rc.999` newer than the floor is accepted; stable workflow invokes it at `.github/workflows/release.yml:160-164` | met |
| Release gate follows the range | Stable validate resolves newest compatible DSH at `.github/workflows/release.yml:66-70` through `scripts/lib/dsh-releases.ts:5-27`, then runs composition/installer at `:156-164`; gate requires successful validate at `:171-186` | met |
| Registry unavailable during validation | `.github/workflows/release.yml:66-70` has no fallback; `scripts/ci-versions.ts:24-32` fails lookup; stable validate failure blocks gate at `:179-185`; prepare step runs only for non-skip | met |
| Prerelease does not run compatibility exercises | `.github/workflows/release.yml:68,75-77` skips matrix resolution and validate; `scripts/test/release-workflow.test.ts:321-344`; packages still declare `engines.dsh` and installer enforcement is unchanged | met |

## Proposal outcomes and design decisions

| Source | Evidence | Status |
| --- | --- | --- |
| Proposal: classify before DSH matrix and validation | `.github/workflows/release.yml:27-77`; `scripts/test/release-workflow.test.ts:321-344` | met |
| Proposal: skip entire validate for alpha/RC | `scripts/release-ci-policy.ts:131-138`; `.github/workflows/release.yml:75-77`; `scripts/test/release-ci-policy.test.ts:55-65`; workflow tests above | met |
| Proposal: stable full suite and unconditional installers | `.github/workflows/release.yml:149-164`; `scripts/test/release-workflow.test.ts:364-387`; policy stable test `scripts/test/release-ci-policy.test.ts:67-75` | met |
| Proposal: gate cannot publish stable after failed validation | `.github/workflows/release.yml:171-186`; exact allowlist test `scripts/test/release-workflow.test.ts:346-352` | met |
| Proposal: keep Hindsight, publication order, stable-only closeout | Hindsight `.github/workflows/release.yml:231-232`; publish needs gate `:248-250`; release needs gate+publish `:322-323`; close-issues only stable `:373-379`; tests `scripts/test/release-workflow.test.ts:129-151,247-313,354-362` | met |
| Proposal: local release:prepare, dogfood, installer selection, prerelease recovery out of scope | `scripts/release-prepare.ts` unchanged; `.github/workflows/release.yml:373-379` retains stable-only closeout/recovery behavior; installer files untouched | met |
| Design: one workflow with pre-validation route | `.github/workflows/release.yml:27-77,171-186`; `scripts/test/release-workflow.test.ts:47-57,321-352` | met |
| Design: three-value `validation_mode` policy | `scripts/release-ci-policy.ts:62-149`; `scripts/test/release-ci-policy.test.ts:54-207`; workflow outputs `:29-31` | met |
| Design: skip whole validate and guard gate by exact result pairs | `.github/workflows/release.yml:75-77,171-186`; `scripts/test/release-workflow.test.ts:321-352` | met |
| Design: preserve Hindsight on fast route | `.github/workflows/release.yml:231-232`; `scripts/test/release-workflow.test.ts:354-362`; Hindsight scripts untouched | met |
| Design: stable ignores affected selection | `.github/workflows/release.yml:108,142-164`; `scripts/test/release-workflow.test.ts:364-387` | met |
| Design: committed runtime and range remain stable-only gates | `.github/workflows/release.yml:68,75-77,127-164,171-186`; installer/market code untouched; tests pin both fast and full routes | met |
| Design non-goal: no job merging, runner change, or dependency-install reduction | Workflow job names and runners unchanged except `versions` renamed to `prepare`; `.github/workflows/release.yml:27-77,248-251,322-324` | met |

## Verification summary

- `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-ci-policy.test.ts scripts/test/release-workflow.test.ts` — 26 tests passed.
- `pnpm exec biome check AGENTS.md` — passed; `AGENTS.md` 15,974 bytes (budget 16,000).
- `git diff --check` — passed.
- Full affected-module gate `DSH_SKIP_UPDATE=1 pnpm verify:changed` — passed: typecheck, lint, build, `gen:check`, `validate:repo`, and affected `scripts/test` suites (51 files; 783 passed, 3 skipped).
- Post-gate `git diff --exit-code` — clean; `pnpm gen:check` — 999 generated files match.
- Bounded seam pass — no stale active `skip_tests`, `release-test-policy.ts`, or `needs.versions` references remain outside historical archive/plan-review records; local alpha-only preparation and recovery behavior are intentional; no safe further simplification was identified.
- Static mapping covers every delta scenario, proposal outcome, and design decision; no code outside the approved implementation and plan bookkeeping was changed.
