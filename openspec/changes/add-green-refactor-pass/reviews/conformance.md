# Conformance

- **Change**: `add-green-refactor-pass`
- **Reviewed tree**: `377d90caf` (base `914b4a005a6ad66f9e101bd7e48a409cfc407108`)
- **Seam simplification pass**: run before conformance over the merged diff from
  `914b4a005` to `377d90caf` (guidance, rulebook summaries, tests and generated outputs). No
  duplicate mechanisms, state/rules or unnecessary adapters introduced by the change were found;
  no safe simplification remained. No code changed after lane PASS at `788446ecc` except
  generated outputs derived from that reviewed source.

## Delta requirements and scenarios

| Requirement / scenario | Status | Evidence |
| --- | --- | --- |
| Change-scoped seam simplification before conformance | met | `delivery-guidance.md:112-119`; `tasks.md` 2.2 result above |
| Seam pass before conformance | met | `delivery-guidance.md:112-119`; final serial group order in `tasks.md` 2.1-2.7 |
| Seam edits refresh lane review | met | `delivery-guidance.md:117-118` (refresh affected lane reviews and checks if code changes) |
| No safe seam simplification | met | `delivery-guidance.md:118` (allow "no safe simplification"); task 2.2 result above |
| Large architectural change | met | `delivery-guidance.md:119`; `skill-provider.test.ts:525` |
| TDD and executable task shape | met | `delivery-guidance.md:89-96`; `skill-provider.test.ts:515-531` |
| Behavior task names post-GREEN pass | met | `delivery-guidance.md:89-96`; tasks 1.1 and 1.2 text; `rulebook.test.ts:52,53,75,76` |
| Post-GREEN simplification | met | `delivery-guidance.md:92-94`; tasks 1.1 and 1.2 executed the pass before lane review; `reviews/lane-1.md` |
| No safe task simplification | met | `delivery-guidance.md:93`; task progress and `reviews/lane-1.md` record no further safe task-scoped simplification |
| Task simplification leaves scope | met | `delivery-guidance.md:119` (neither pass starts repo-wide or architectural restructuring); `skill-provider.test.ts:525` |
| Non-behavioral task | met | `delivery-guidance.md:94-95` (docs/config/generated output name lint/build/schema check) |
| Refactor task | met | `delivery-guidance.md:94` (refactors green before/after) |
| Final serial task group and conformance | met | `delivery-guidance.md:112-119`; `tasks.md` 2.1-2.7 |
| All lanes ready | met | `delivery-guidance.md:112-114`; lane review PASS in `reviews/lane-1.md`; serial group starts with seam pass in task 2.2 |
| Conformance coverage | met | this matrix |

## Proposal goals and design decisions

| Goal / decision | Status | Evidence |
| --- | --- | --- |
| Task-scoped post-GREEN simplification before lane review, behavior-preserving, no extra artifact | met | `delivery-guidance.md:89-96`; `skill-provider.test.ts:515-524`; tasks 1.1-1.2; `reviews/lane-1.md` |
| Seam pass over merged diff before conformance/full gate, lane refresh on change | met | `delivery-guidance.md:112-119`; `skill-provider.test.ts:526-531`; task 2.2 result |
| Update delta spec, guidance, rulebook summaries, tests and generated outputs | met | delta spec committed at `3fcd39d83`; guidance/rulebook/tests at `788446ecc`; generated outputs at `377d90caf`; `gen:check` 811 files match |
| No new skill, reviewer, artifact, user gate or dependency; style stays non-blocking; no line-count target | met | `delivery-guidance.md:63-65` (style comments don't), `:93-94`, `:118-119`; no manifest or dependency changes; `skill-provider.test.ts:524-525`; design decision 3 |
| D1 task pass inside behavior task | met | `delivery-guidance.md:89-96`; tasks 1.1-1.2; `reviews/lane-1.md` |
| D2 seam pass before conformance; refresh lane reviews and checks if code changes | met | `delivery-guidance.md:112-119`; task 2.2 result; serial order in `tasks.md` 2.2-2.4 |
| D3 bounded objective cleanup, no taste blocker, large architectural changes separate | met | `delivery-guidance.md:63-65`, `:92-94`, `:118-119`; `skill-provider.test.ts:515-531` |
| D4 replacement wording within budget, rulebook match, test guards, clean generation | met | guidance is 10,207 of 10,240 UTF-8 bytes; `skill-provider.test.ts:494-513`; `rulebook.ts:82,97`; `rulebook.test.ts:52-53,75-76`; `gen:check` and `validate:repo` passed |

## Verification evidence

- Test-first RED observed before implementation for the new guidance and rulebook obligations,
  and again before the lane-review repair; GREEN: `pnpm exec vitest run
  packages/plugin-openspec/test/skill-provider.test.ts
  packages/plugin-openspec/test/rulebook.test.ts` passed 25/25.
- `node scripts/build.ts` and `node scripts/generate.ts` wrote only the expected
  `plugin-openspec/lib/rulebook.js` and setup-vendored copies.
- `node scripts/generate.ts --check` reported 811 generated files match; `node
  scripts/validate-repo.ts` scanned 1823 files with no problems; Biome checks on the touched
  TypeScript files passed.
