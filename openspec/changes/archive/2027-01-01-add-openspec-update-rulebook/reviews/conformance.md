# Conformance Matrix

- **Change**: `add-openspec-update-rulebook`
- **Implementation commit**: `b10970480b28eb08ed433e3f1d0ca8e11f5abc0a`
- **Scope**: delta spec `specs/openspec-skills/spec.md` (modified rulebook requirement), proposal
  goals, design decisions D1–D4, non-goals, seam pass and rendered/check evidence.

## Change-scoped seam pass

Inspected the merged diff `53dfb32e0..b10970480` for duplicate mechanisms, state, rules or
unnecessary adapters introduced by this change. The implementation adds one data entry to the
existing rulebook array, widens the two existing id unions, changes one summary string and
extends existing tests; the generic rulebook renderer and workflow paths are reused unchanged.
No safe simplification was found. The seam pass changed no source, guidance, test or generated
file and added no artifact or gate.

## Delta requirements

| Requirement / scenario | Result | Evidence |
| --- | --- | --- |
| Plugin settings rulebook with plugin-managed workflows (modified: includes Update) | met | `src/host/rulebook.ts:4,57-122` returns Explore, Propose, Update, Apply, Archive; `src/client/panel.ts:188` widens the client id union; `src/client/index.tsx:239` row summary names Update |
| Settings available for both installation forms | met | Registration entries for setup and direct bundle are at `src/client/index.tsx:514-528`; `test/panel.test.ts:2009-2013` asserts both keys, and the settings render test at `test/panel.test.ts:2270-2342` remains green |
| Explore delivered guidance and scope | met | Existing Explore rulebook entry and assertions unchanged; `test/rulebook.test.ts:36-48`; full suite passes |
| Propose shows delivery guidance | met | Existing Propose entry and assertions unchanged; `test/rulebook.test.ts:53-76`; full suite passes |
| Apply shows delivery guidance | met | Existing Apply entry and assertions unchanged; `test/rulebook.test.ts:99-114`; full suite passes |
| Update shows polish rules and command | met | `src/host/rulebook.ts:90-107` adds id `update`, label `Update`, skill `openspec-update-change`, draft `/openspec-update-change <name>`, custom true, instructions summary and four notes; `test/rulebook.test.ts:30-35,73-98` asserts order, fields and clauses; `test/panel.test.ts:2305-2316,2346-2355` asserts the rendered command/content; rendered evidence `reviews/ui/rulebook-update.png` and `reviews/ui/rulebook-update-context.png` show the Update card in the actual settings page |
| Row summary lists Update | met | `src/client/index.tsx:239`; `test/panel.test.ts:241,2357-2361` asserts the summary view names `Explore, Propose, Update, Apply, and Archive` |
| Archive remains official-only with retained safeguards | met | Existing Archive entry/assertions unchanged; `test/rulebook.test.ts:105-121`; full suite passes |
| Runtime summary is observational | met | Runtime summary rendering is at `src/client/index.tsx:883-900`; rulebook route tests assert no acquire/refresh (`test/rulebook.test.ts:210-211`) |
| Reading and retrying have no triggers | met | Existing route tests assert no acquire/refresh (`test/rulebook.test.ts:210-211`); no runtime/session code changed |
| Rulebook data is missing or unavailable | met | Existing panel error/Retry test `test/panel.test.ts:2363-2381` asserts the error, Retry function and second fetch at `2371-2379`; rulebook route tests remain green |

## Proposal goals, design decisions and non-goals

| Plan obligation | Result | Evidence |
| --- | --- | --- |
| G1 Update visible in rulebook with skill, command and plugin-managed rules | met | Rulebook entry `src/host/rulebook.ts:90-107`; rendered Update card inspected in `reviews/ui/rulebook-update.png`; GIF `reviews/rulebook-update.gif` |
| G2 accurate to delivered update-polish without a duplicated policy list | met | Instructions summarize audit against current loaded customizations, five gap statuses, plan-only repair and handoff; notes explain load order and non-duplicated checklist; text matches `assets/guidance/update-polish.md` |
| G3 types, summary and tests updated without new panel action or runtime change | met | `src/client/panel.ts:188`, `src/client/index.tsx:239`, focused tests 240 passed; no changes to `OFFICIAL_WORKFLOWS`, skills delivery, runtime or archive |
| D1 Update between Propose and Apply; draft string plus no-panel note | met | Order asserted `test/rulebook.test.ts:30-35`; no-panel note `src/host/rulebook.ts:101`; rendered evidence shows Update above Apply |
| D2 summary/notes content | met | `src/host/rulebook.ts:97-106`; assertions `test/rulebook.test.ts:78-98` |
| D3 client summary, tests and generated output | met | `src/client/index.tsx:239`; panel tests `test/panel.test.ts:241,2305-2361`; generated outputs rebuilt and `node scripts/generate.ts --check` reports 893 generated files match |
| D4 rendered evidence before integration and genuine GIF | met | Real settings page exercised in isolated dev host; frames captured and inspected under `reviews/ui/`; GIF `reviews/rulebook-update.gif` (2 frames, 1424×849, 164,443 bytes) recorded in `reviews/gif-evidence.md` |
| No new panel button/action or changed skill delivery/runtime/config/archive | met | Diff limited to rulebook data, id unions, summary string, tests, generated copies; `lib/skills.js`, runtime, config, archive unchanged |
| Seam pass and generated/vendored consistency | met | Seam section; build wrote 26 packages/10 client bundles, gen wrote 893 files, generated/vendored copies match |

## Rendered evidence

- **Tree**: implementation + generated output commit `b10970480b28eb08ed433e3f1d0ca8e11f5abc0a`
- **Environment**: isolated dev host using throwaway `DSH_HOME` and `DSH_DEV_HOME` under `.tmp/`,
  local setup linked from the checkout; live profile and Desktop session untouched. Chromium
  headless viewport 1424×849, dark theme.
- **Scenario**: Plugins → dsh-studio → OpenSpec settings page, scrolled to the Update card between
  Propose and Apply. The card shows `Update`, `openspec-update-change`,
  `/openspec-update-change <name>`, the full custom-instructions summary and all four behavior
  notes including the absence of a panel button and the plan-only boundary.
- **Artifacts**: `reviews/ui/rulebook-update-context.png`, `reviews/ui/rulebook-update.png` and
  `reviews/rulebook-update.gif` (2 real browser frames, 1,400 ms and 2,600 ms, loop 0, 1424×849,
  164,443 bytes, SHA-256 `5641040a277a1a396f7809d74a492ed53048a4a824205d401f0406f66a7101e2`).
  Both frames were opened and inspected; no sign-in dialog, secrets, session content or unrelated
  application data are present. The sign-in prompt was closed before capture.

## Checks and limits

- Focused `rulebook.test.ts` + `panel.test.ts`: 240 tests passed after implementation (author-run,
  reported to reviewers).
- `node scripts/build.ts` and `node scripts/generate.ts` completed; `node scripts/generate.ts
  --check` reports 893 generated files match; `pnpm validate:repo` scanned 2,095 files with no
  problems; `pnpm exec biome check` on touched source, test and compiled files passed with six
  existing warnings in panel test helpers; `git diff --check` passed.
- Full integrated gate `pnpm verify:changed` is recorded in `reviews/full-gate.md`.
- Tests and rendered evidence prove that the settings page exposes and renders the Update
  rulebook entry. They do not prove that a model follows the Update skill's procedure on a real
  change; that remains covered by delivery tests and future use.
