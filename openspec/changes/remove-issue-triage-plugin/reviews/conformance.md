# Conformance

- **Change**: `remove-issue-triage-plugin`
- **Implementation commit**: `23eb0fca3`
- **Scope**: remove `@dsh-studio/plugin-issue-triage` and all live references, retire the
  `issue-triage` capability, regenerate setup outputs.

## Removed requirement mapping

All `issue-triage` requirements are retired by the delta
`specs/issue-triage/spec.md`; each row below records where the removed behavior used to live and the
evidence that no live implementation remains. The main spec
`openspec/specs/issue-triage/spec.md` stays until the owner's post-merge archive step.

| Requirement | Evidence / migration |
| --- | --- |
| The triage run stops without a usable gh | Removed with `packages/plugin-issue-triage/**` and the README plugin row; no preflight ships. `git ls-files packages/plugin-issue-triage` is empty. |
| Every verdict carries evidence | No triage verdict code or skill guidance remains; reference audit matches are limited to the pending main spec, the negative legacy-draft test, and the composition absence check. |
| Closes are limited and owner decisions are asked | The bundled gh write fixtures and skill were deleted with the package; no comment/close path ships. |
| Valid issues are clustered and capped | No clustering code or skill guidance remains; the delta migration records the OpenSpec propose workflow as the replacement. |
| A proposal is a draft | `.dsh/issue-triage/drafts` is no longer produced or read; `scripts/test/design-mockups.test.ts` "ignores a legacy issue-triage draft record and validates only the README record" proves the old draft is ignored. |
| Promotion enters the normal intake | The skill is removed; the packaged OpenSpec propose workflow is unchanged and named in the delta migration. |
| GitHub writes are lead-only and idempotent | No triage marker writer ships; the remaining GitHub "triage" permission and schedule test names are unrelated GitHub roles and generic scheduling fixtures. |
| One report table | No triage report code remains; the delta migration records manual status reporting. |

## Removed scenario mapping

All 12 scenarios of the retired `issue-triage` capability are `met (retired)`: the skill, its
fixtures and every live consumer that produced the scenario behavior were removed, and the delta
names the replacement path. The pending main spec is the only file that still carries the scenario
text until the owner's post-merge archive step.

| Requirement | Scenario | Status | Evidence / migration |
| --- | --- | --- | --- |
| The triage run stops without a usable gh | Missing authentication | met (retired) | Preflight guidance and its gh fixture were removed with the 17 package files; delta migration says to check `gh auth status` and the OpenSpec root manually. No triage preflight call remains. |
| Every verdict carries evidence | A fixed verdict carries a command | met (retired) | Verdict guidance was removed with `SKILL.md`; no code emits triage verdicts. Delta migration records evidence in the normal issue/change workflow. |
| Every verdict carries evidence | A duplicate names its canonical issue | met (retired) | Duplicate-verdict guidance and the gh write-path fixtures were deleted with the package; no triage comment path remains. |
| Closes are limited and owner decisions are asked | A duplicate is closed | met (retired) | Comment/close guidance and the gh write-path fixtures were removed; delta migration says to close issues manually with evidence. |
| Closes are limited and owner decisions are asked | Invalid needs the owner | met (retired) | Owner-approval guidance was deleted with the skill; no automatic invalid-close path remains. |
| Valid issues are clustered and capped | Two symptoms share one change | met (retired) | Clustering guidance was removed; delta migration points to the OpenSpec propose workflow. |
| Valid issues are clustered and capped | The cap defers the rest | met (retired) | Cap and deferral guidance was removed; no triage drafting path remains. |
| A proposal is a draft | A drafted cluster | met (retired) | No writer produces `.dsh/issue-triage/drafts`; the regression test proves the legacy draft record is ignored, and the delta migration documents the replacement path. |
| Promotion enters the normal intake | Promotion starts the intake | met (retired) | Skill promotion guidance was deleted; the packaged OpenSpec propose workflow is unchanged and named in the delta migration. |
| GitHub writes are lead-only and idempotent | A second run posts nothing | met (retired) | Triage marker and idempotency guidance was removed with `SKILL.md`; no triage marker writer ships. |
| GitHub writes are lead-only and idempotent | A worker cannot comment | met (retired) | The worker-draft/lead-comment split was removed with the skill; no triage subagent draft path remains. |
| One report table | The report ends the run | met (retired) | Report-table guidance was deleted with the skill; the delta migration records manual status reporting. |

## Proposal goals and design decisions

| Item | Evidence |
| --- | --- |
| Remove every live package, generated artifact, config reference, doc row, test, and requirement | 17 package files and 8 vendored files deleted; setup manifest, bundle list, and patch row dropped; `tsconfig.json`, `profiles/desktop.plugins.json`, `README.md` updated; `openspec/specs/issue-triage/spec.md` remains unchanged until the owner's post-merge archive step; `pnpm-lock.yaml` importer removed. |
| Update live consumers | `scripts/lib/design-mockups.ts` drops the draft record; `packages/plugin-session-retro/assets/session-retro/SKILL.md` drops the removed skill name; `scripts/validate-composition.ts` asserts the removed row is absent; vendored session-retro skill refreshed by `pnpm gen`. |
| Keep setup generation, lockfile, profile, and validation reproducible | `DSH_SKIP_UPDATE=1 pnpm install`, `pnpm gen`, `pnpm build`, `pnpm gen`; `pnpm gen:check` reports 1032 generated files match for 27 plugins; `pnpm validate:repo` reports 2592 files scanned, 27 plugin packages, no problems. |
| D1 Delete package and let generation prune setup outputs | `pnpm gen` wrote 1032 files for 27 plugins, 1 library, 21 defaults, 1003 vendored; `packages/setup/package.json`, `packages/setup/cordis.patch.yml`, and vendored tree omit `plugin-issue-triage`. |
| D2 Drop project reference, profile entry, README row, lockfile | Diffs in `tsconfig.json`, `profiles/desktop.plugins.json`, `README.md`, `pnpm-lock.yaml`. |
| D3 Replace composition assertions with absence check | `scripts/validate-composition.ts` step "ship no removed workflow, delegation, codex-subagent, or issue-triage row"; `scripts/test/validate-composition-defaults.test.ts` passed; `pnpm validate:composition` result below. |
| D4 Design mockup checker reads only `mockups/README.md` | `scripts/lib/design-mockups.ts` `checkCapture`/`checkDesignMockups`; 35 tests in `scripts/test/design-mockups.test.ts` passed, including the legacy-draft-ignored test and existing `source:`/hash/checklist/citation/task cases. |
| D5 Session-retro skill exclusion line reworded | Diff in `packages/plugin-session-retro/assets/session-retro/SKILL.md` and its vendored copy; `packages/plugin-session-retro/test/skill-content.test.ts` passed. |
| D6 Retire capability through delta with `retire_capabilities: true` | `openspec/changes/remove-issue-triage-plugin/.openspec.yaml`, delta `specs/issue-triage/spec.md` with all 8 REMOVED requirements and migrations; `openspec validate remove-issue-triage-plugin` reports valid. |
| D7 No visible behavior, motion evidence not applicable | The change removes a Host-only skill bundle and updates repository checks, docs, specs, and generated outputs; no UI, screen, or user journey changes, so no MP4/GIF demo was recorded. |

## Seam pass

A bounded change-scoped seam pass over the merged diff found no duplicate mechanism, state, rule, or
unnecessary adapter introduced by the change. The unused composition overlay helper was already
removed in the implementation commit. No safe change-scoped simplification remained after lane
reviews; no code changed after the lane reviews.

## Full gate evidence

- `DSH_SKIP_UPDATE=1 pnpm verify:changed` — exit 0 on rerun: typecheck, lint (1010 files), build
  (27 workspace packages, DSH 0.4.0-rc.2, 12 client bundles), `gen:check` (1032 generated files
  match for 27 plugins and 1 library), `validate:repo` (2592 files scanned, 27 plugin packages, no
  problems), and affected Vitest (363 passed files / 1 skipped, 4597 passed tests / 5 skipped). The
  first run hit one unrelated timing failure in
  `packages/plugin-telegram/test/mesh-emergency-hub.test.ts` ("not the active Hub"); that test
  passed in isolation (9/9) and the full rerun passed.
- `pnpm build` — exit 0: 27 workspace packages, DSH 0.4.0-rc.2, 12 client bundles written.
- `pnpm gen:check` — exit 0: 1032 generated files match (27 plugins, 1 library).
- `pnpm validate:repo` — exit 0: 2592 files scanned, 27 plugin packages, no problems.
- `pnpm validate:composition` — exit 0: setup composes on DSH pnpm dlx
  `@deepseek-ai/dsh@0.4.0-rc.2`; the "ship no removed workflow, delegation, codex-subagent, or
  issue-triage row" step passed.
- `pnpm validate:installer` — exit 0: `install.ps1` enables the setup on DSH 0.4.0-rc.2.
- `openspec validate remove-issue-triage-plugin` — valid.
- Targeted Vitest (`scripts/test/design-mockups.test.ts`,
  `scripts/test/validate-composition-defaults.test.ts`, `scripts/test/generate.test.ts`,
  `packages/plugin-session-retro/test/skill-content.test.ts`) — 4 files, 93 tests passed.
- Release preparation at `a382701b3` (`pnpm release:prepare --version 11.1.1-rc.2` with
  `DSH_SKIP_UPDATE=1`) reran the full gate on the merged tree: 363 passed files / 1 skipped, 4597
  passed tests / 5 skipped, 1032 generated files match, `validate:repo` clean, and
  `node scripts/check-hindsight-acceptance.ts` reported a verified pass report.

## Post-release dogfood follow-up

`pnpm dogfood` after the `v11.1.1-rc.2` release found that the live owner patch still carries a
`dsh-studio-issue-triage` disabled override, and the removed row is missing from both dumps. The
retired owner-row set in `scripts/lib/dogfood.ts` now includes `dsh-studio-issue-triage`, covered by
the `scripts/test/dogfood.test.ts` test "accepts the retired issue-triage row when it disappears or
stays absent" (76 tests passed). The rerun of `pnpm dogfood` passed the full install.ps1
round-trip against a copy of the desktop profile. The fix ships in the next RC `v11.1.1-rc.3`.
