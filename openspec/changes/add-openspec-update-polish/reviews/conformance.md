# Conformance Matrix

- **Change**: `add-openspec-update-polish`
- **Reviewed implementation commit**: `9cab4f45c3a387dc2a0e65aa5b951dfb711ad8db`
- **Scope**: delta spec `specs/openspec-skills/spec.md`, proposal goals, design decisions
  D1–D4, non-goals, the change-scoped seam pass and delivery evidence.

## Change-scoped seam pass

Inspected the merged diff `56d754811..9cab4f45c` for duplicate mechanisms, state, rules or
unnecessary adapters introduced by this change. The implementation reuses the existing
`ASSET_CANDIDATES`/constructor/`provider.get()` composition, adds one conditional branch for the
update-only asset, and shares the existing delivery guidance and reviewer routing without copying
their policy. The test additions cover distinct delivery assertions and do not duplicate existing
coverage. No safe simplification was found; the seam pass changed no source, guidance, test or
generated file and added no artifact or new gate.

## Delta requirements

| Requirement / scenario | Result | Evidence |
| --- | --- | --- |
| Update-change polish guidance | met | `assets/guidance/update-polish.md:1-11`; only update-change receives it in `src/host/skills.ts:31-35,47-50,274,291,371-377`; manifest `package.json:58`; generated `lib/skills.js` and setup copy |
| Update loads polish guidance | met | `test/skill-provider.test.ts:366-393` asserts upstream, delivery guidance, routing, polish and adapter order; cached upstream files remain untouched by the existing provider read |
| Other skills stay separate | met | `src/host/skills.ts:371-377` gates the asset on `UPDATE_SKILL`; `test/skill-provider.test.ts:375-391` asserts the heading is absent from all other five skills |
| Polish guidance budget and non-duplication | met | Asset is 2,482 UTF-8 bytes, LF-only; `test/skill-provider.test.ts:550-591` asserts 4,096-byte cap, LF, procedure references to loaded guidance and absence of concrete policy enumerations |
| Customization-driven audit before update polish edits | met | `assets/guidance/update-polish.md:3,5,7` derives the checklist from the current loaded delivery guidance/routing and requires it before edits; delta text matches |
| Target change is audited on invocation | met | `assets/guidance/update-polish.md:5,7` covers `/openspec-update-change <name>`, whole-change audit against current customizations, and citing the customization per gap; `test/skill-provider.test.ts:556-572` covers trigger, checklist source and citation clauses |
| Accepted spec is named | met | `assets/guidance/update-polish.md:5` requires mapping to the related active change without editing accepted specs and asks when ambiguous or missing; `test/skill-provider.test.ts:562-564` asserts the mapping clause |
| Gap matrix is reported | met | `assets/guidance/update-polish.md:7` lists all five statuses and citation; `test/skill-provider.test.ts:569-571` asserts the status set |
| Plan-only update polish and handoff | met | `assets/guidance/update-polish.md:9,11` limits edits to planning artifacts, allows missing required artifacts/already-approved reference/spec-review record, forbids code/implementation/execution reviews/evidence, requires truthful history and fresh spec review |
| Missing execution work is not fabricated | met | `assets/guidance/update-polish.md:11` assigns remaining work to Apply/verifier and forbids fabricated verdicts/evidence; `test/skill-provider.test.ts:576-584` asserts boundary, handoff and true spec-review clauses; negative assertions at `586-591` prevent copied policy lists |
| Missing plan artifact or review record | met | `assets/guidance/update-polish.md:9` permits creating missing required artifacts, copying an already-approved tracked reference and writing the spec-review record under current customizations/schema, forbids invented approval and preserves history; `test/skill-provider.test.ts:573-575` asserts the permission clause |
| Fresh review after material edits | met | `assets/guidance/update-polish.md:11` requires a fresh independent spec review, recording its true verdict and repair/re-review; `test/skill-provider.test.ts:582-584` asserts the clause |

## Proposal goals, design decisions and non-goals

| Plan obligation | Result | Evidence |
| --- | --- | --- |
| G1 customization-driven audit, not duplicated policies | met | `update-polish.md:3,7`; `design.md` D1–D2; tests for checklist source and concrete non-duplication |
| G2 default `/openspec-update-change <name>` audit and gap matrix | met | `update-polish.md:5,7`; tests for invocation, accepted-spec mapping, statuses and citation |
| G3 plan-only repair and truthful history | met | `update-polish.md:9,11`; tests for missing plan-artifact permission, boundary and fresh review |
| G4 no new skill, UI, config, runtime or duplicated policy | met | Only asset, provider composition, manifest, tests and generated copies changed; `delivery-guidance.md` unchanged and remains within its 10,240-byte budget; rulebook/config/runtime sources untouched |
| D1 update-only asset, load order and 4,096-byte budget | met | `skills.ts:47-50,291,371-377`; `test/skill-provider.test.ts:366-393,550-553`; manifest line 58 |
| D2 audit against currently loaded customizations with five gap statuses | met | `update-polish.md:3,5,7`; `test/skill-provider.test.ts:550-591` |
| D3 plan-only repair, missing-artifact exception, true spec review only | met | `update-polish.md:9,11`; tests at 573-584 |
| D4 wiring, manifest and delivery tests | met | Source, manifest, tests, generated setup copies; `node scripts/build.ts`, `node scripts/generate.ts` |
| Seam pass before conformance | met | This record, seam-pass section: no duplicate mechanisms found and no code changed |
| No lane/integration review, GIF, conformance, full gate, code edit or PR work in Update | met | Asset boundary line 11 and plan-only repair line 9; no new runtime/tooling code added |
| Accepted specs, upstream cache and generic delivery guidance unchanged | met | Diff `56d754811..9cab4f45c`; `delivery-guidance.md` hash/content unchanged; no writes to accepted specs |

## Checks and limits

- Focused `skill-provider` suite: 18 tests passed after the final asset and test edits (author-run,
  reported to lane and integration reviewers).
- `node scripts/build.ts` wrote 26 package builds and 10 client bundles; `node
  scripts/generate.ts` wrote 891 generated files; `node scripts/generate.ts --check` reports 891
  generated files match; `pnpm validate:repo` scans 2,086 files with no problems;
  `pnpm exec biome check` on touched source, test, manifest and guidance passed; `git diff
  --check` passed.
- The source asset and setup-vendored copy hash-match; compiled `lib/skills.js` and
  `lib/skills.d.ts` are regenerated from source.
- Full integrated gate `pnpm verify:changed` is recorded separately in `reviews/full-gate.md`.
  Tests prove delivery of the procedure and composition, not that a model obeys the audit or that
  a real stale change is fully polished; no runtime end-to-end stale-change test is added.
