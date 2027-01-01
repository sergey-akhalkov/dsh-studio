# Integration Review — fast-prerelease-ci

- **Change**: `fast-prerelease-ci`
- **Reviewers**: Codex (`subagent_codex`), fresh read-only sessions `integration-review-fpci` (round 1) and `integration-rereview-fpci` (round 2)
- **Preferred reviewer**: Codex; **actual reviewer**: Codex for both rounds; no fallback
- **Reviewed commit**: `21b9a9793` (final), with implementation code at `922d7b5b3`; base `origin/main` `97f4d4b7a25f535e3834efc7321e26058e38d3a7`
- **Verdict**: PASS after closure of one documentation-evidence finding
- **Redaction**: reviewer requests contained no credentials, tokens, keys, or other secret values; no redaction was required
- **Visible interface / motion evidence**: not applicable — this change alters only CI and repository guidance; no rendered UI, interaction state, or user-visible motion exists

## Reviewed scope

The reviewer checked the combined implementation diff against the merged plan (`proposal.md`, `design.md`, the three delta specs, and `tasks.md`), the accepted specs and non-goals, and the full conformance matrix in `reviews/conformance.md`. It verified the final tree rather than relying on author checkboxes. All 53 delta-spec scenarios, proposal outcomes, and design decisions have concrete `met` evidence; no scenario gap or requirement contradiction remains.

## Requirement matrix

| Capability / requirement | Verdict | Independent confirmation |
| --- | --- | --- |
| `daily-release` — Release-only CI validation for prereleases | met | `scripts/release-ci-policy.ts` selects `skip` only for main-push alpha/RC version transitions; `prepare` classifies before DSH lookup; matrix and whole `validate` job are skipped; PR/ordinary/legacy/plain dispatch stay affected; invalid candidates fail closed |
| `daily-release` — Full validation for stable releases | met | stable transition and stable recovery select `full`; `pnpm test` runs the configured whole suite; composition and installer run unconditionally for `full`; failed stable validation cannot satisfy the gate |
| `daily-release` — Local release preparation gates | met | `scripts/release-prepare.ts` unchanged; alpha static and RC/stable full local gates retain their tests and behavior |
| `daily-release` — Channel-specific release gates | met | Hindsight remains unconditional in gate and market generator; RC pass/interim policy and stable pass requirement are unchanged |
| `plugin-market` — Publication gate | met | publish requires successful gate; alpha/RC fast route is allowed only as successful `prepare` + `skip`/`skipped`; stable failures and failed prerelease gates deploy no index |
| `plugin-market` — GitHub Release publication | met | release remains after successful gate and Pages publish; alpha/RC use generated manual notes and `--prerelease`; stable notes, v2.0.0 migration note, existing-Release idempotency and failure ordering remain intact |
| `portable-setup` — Prebuilt distribution | met | stable full route rebuilds and rejects drift; release-only route publishes committed runtime; build-script rejection remains in published-manifest validation |
| `portable-setup` — Dependency-contained plugins | met | generator dependency-containment checks remain and run through stable `gen:check`/`validate:repo`; prerelease fast route skips validation while package manifests remain inputs |
| `portable-setup` — Generated composition patch | met | stable validation runs the generation check; release-only route preserves the committed patch |
| `portable-setup` — Compatibility declaration and release gate | met | stable runs newest-compatible DSH lookup, composition and installer; prerelease skips lookup/exercises but keeps package ranges and installer enforcement; registry failure blocks stable validation |

## Findings and closure

### Round 1 — FINDINGS at `5c605e89a`

One must-fix finding: `reviews/conformance.md:68–71` attributed DSH range, prerelease, and below-floor checks to `scripts/test/validate-installer.test.ts`. That Vitest file covers fixture-server and bundle-selection behavior, not the DSH range. The actual checks are in `scripts/validate-installer.ts:2932-3013` and in `install.ps1`, and stable CI runs `pnpm validate:installer` at `.github/workflows/release.yml:160-164`; they are not part of the affected-Vitest gate.

No implementation defect, scope violation, or non-goal contradiction was found.

**Closure in `21b9a9793`**: conformance rows 68–71 now cite `scripts/validate-installer.ts:2932-2964` (in-range prerelease), `:2966-3013` (below-floor refusal with range/action and no home/plan change), `install.ps1:191,1274-1275`, and the separate `pnpm validate:installer` workflow invocation at `release.yml:160-164`, explicitly not claiming affected Vitest coverage.

### Round 2 — PASS at `21b9a9793`

The fresh Codex reviewer confirmed the finding is closed, no false conformance claims remain, the combined implementation meets all delta requirements/proposal/design, scope and non-goals are respected, UI/motion evidence is legitimately N/A, the worktree is clean, and current `origin/main` is an ancestor of HEAD. No must-fix or optional findings remain.

## Verification evidence

- `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-ci-policy.test.ts scripts/test/release-workflow.test.ts` — 26 passed.
- `DSH_SKIP_UPDATE=1 pnpm verify:changed` — exit 0: typecheck, lint, build, `gen:check`, `validate:repo`, and affected `scripts/test` suites (51 files; 783 passed, 3 skipped).
- Post-gate `git diff --exit-code` — clean; `pnpm gen:check` — 999 generated files match.
- `pnpm exec biome check AGENTS.md` — clean; `AGENTS.md` 15,974 bytes, within 16,000-byte budget.
- `openspec validate fast-prerelease-ci --strict` — valid.
- Code has not changed since `922d7b5b3`; later commits are review records, checked tasks, and conformance evidence. The full gate was not rerun after the conformance-evidence correction because no executable input changed.
- Both independent lane reviews passed: `reviews/lane-1.md` at `00bd787ae`, `reviews/lane-2.md` at `922d7b5b3`.
- Seam pass removed stale alpha-only CI logic and old policy files; no safe further simplification remained. Local alpha-only preparation, recovery, installer, and market-policy behavior remain intentionally unchanged.

## Handoff

The implementation is ready for owner review. The implementation PR is opened only after this PASS and must not be merged by an agent. Motion/UI evidence is not applicable. The plan's archive-time spec sync and owner-merge workflow remain follow-up work outside Apply.
