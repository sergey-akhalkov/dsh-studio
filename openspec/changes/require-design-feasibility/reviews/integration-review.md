# Integration Review

- **Change**: `require-design-feasibility`
- **Reviewer**: fresh read-only `subagent_codex` sessions `integration-reviewer-feasibility`
  (initial) and `integration-recheck` (focused re-review); author is `lead`
- **Base**: `f9a24b4112`
- **Reviewed commit**: `0a9b1a3cbb19e1161b32735d63c046e5ab52a4f2`
- **Prior reviewed commit**: `8caeaae42392`
- **Verdict**: PASS
- **Scope**: full diff `f9a24b4112..0a9b1a3cbb19`, proposal, design, both delta specs, tasks,
  `reviews/spec-review.md`, `reviews/lane-1.md`, `reviews/conformance.md`, delivered guidance,
  rulebook source/compiled output, tests, generated setup copies and current specs.

## Findings and closure

The integration review at `8caeaae42392` returned FINDINGS for inaccurate line references in
`reviews/conformance.md`; the implementation itself conformed. The five reference corrections
(Explore fallback, external-change blockers, research boundary, prototype clauses and delivery
reassessment) were made in `0a9b1a3cbb19`. The focused re-review verified each corrected reference
against the actual files, confirmed all other rows were already met, and found no remaining
inaccurate evidence or uncovered requirement, scenario, goal or decision.

The reviewer confirmed spec and lane review records remain valid, only `reviews/conformance.md`
changed since `8caeaae42392`, implementation inputs are unchanged from the full-gate commit
`2f7563b1b`, generated/vendored counterparts match byte-for-byte, delivery guidance measures
10,222/10,240 UTF-8 bytes, and no out-of-scope edits, secrets or machine-specific absolute paths
were introduced.

## Conformance matrix

Every delta requirement and scenario is `met`; the detailed evidence locations are in
`reviews/conformance.md`, verified row by row by the integration reviewer.

| Delta requirement / scenario | Result |
| --- | --- |
| `openspec-explore` — Feasible option verification in Explore | met |
| Option verified against real contracts | met |
| Collaboration suspended or Codex unavailable | met |
| Missing or future capability | met |
| Unapproved external change | met |
| Unsettled critical assumption | met |
| Research boundary preserved | met |
| `openspec-explore` — Verified prototype mechanisms in Explore | met |
| Prototype shows verified mechanism | met |
| `openspec-delivery-flow` — Verified design feasibility before options | met |
| Option recorded with evidence | met |
| Direct Propose shows no unverified prototype | met |
| Out-of-scope or unavailable dependency | met |
| `openspec-delivery-flow` — Prototype mapping and feasibility reassessment | met |
| Approved prototype maps to mechanisms | met |
| Platform base or scope changes | met |
| `openspec-delivery-flow` — Spec review precedes the human handoff (modified) | met |
| Plan reaches the user only after PASS | met |
| Plan edit after PASS | met |
| Checkbox-only progress does not stale the plan | met |
| Spec-less change | met |
| Review criteria | met |
| No runtime reproduction required | met |

Proposal goals and design decisions D1–D3, delivery boundaries/local precedence, non-goals,
provider lifecycle/migration and the byte budget are also `met`.

The reported full gate (503 tests, TypeScript, Biome, generation check and repository validation)
remains applicable because implementation inputs are unchanged since `2f7563b1b`.

## Limits and next actions

The reviewer did not rerun write-producing checks; the gate results remain author-reported and
were inspected for plausibility and coverage. No visible runtime behavior changed, so no GIF
capture is required. PR task 2.6 remains open pending owner authorization; branch refresh, any
required re-verification and mergeability confirmation remain prerequisites before publication.
No code changes follow this PASS before PR preparation.

## Base update re-review

- **Reviewed commit**: `a9deb0058ba855f5557eb6abd2cf1b01dea5f5ff`
- **Prior reviewed commit**: `0a9b1a3cbb19`
- **Reviewer**: fresh read-only `subagent_codex` session `integration-base-recheck`
- **Verdict**: PASS
- **Base update**: merged `origin/main` `8528d1b88`; its two profile-selection commits
  (`6618fa5ce`, `8528d1b88`) only touch `profiles/desktop.plugins.json` and cancel each other.

The merge tree equals its first parent `dc29f2ea1` and matches `8528d1b88` for the profile file;
no conflict resolution changed reviewed implementation, guidance, specs, tests or generated
outputs. All conformance rows remain `met`, spec/lane/integration records remain valid, the
rerun merged-tree gate is green (503 tests, tsc, biome, gen:check, validate:repo), guidance
remains 10,222/10,240 bytes, and no out-of-scope edits, secrets or absolute machine paths were
introduced. Explicit owner authorization satisfies the merge-ownership condition; task 2.6 remains
pending until PR creation and mergeability verification.

## CI-unblocking runtime fix

- **Reviewed commit**: `08b1db4d8c11d9a5ec02f95629bfb359cf708813`
- **Diff**: `9d1beab79a61..08b1db4d8c11` (`runtime.ts`, `runtime.test.ts`, compiled
  `lib/runtime.js`, setup-vendored copy)
- **Reviewer**: fresh read-only `subagent_codex` session `runtime-fix-reviewer`
- **Verdict**: PASS

PR #84 CI failed twice on the existing runtime test `emits one selection-change notification per
managed generation` (expected `[1,2]`, received `[1,1,2]`). The cause was confirmed locally with a
Windows junction/POSIX symlink: `syncFromRecord()` adopted a record using the `realpath`-resolved
executable while the first install kept the alias path, and `adopt()` treated that path-only
difference as a selection change. The fix notifies only on a real selection change
(undefined previous or differing generation/version/source); the test now exercises a real
junction/symlink alias. It failed before the fix with `[1,1,2]` and passed after; the full affected
suite passed 503 tests with tsc, biome, gen:check and validate-repo green. The reviewer confirmed
minimality, preserved external/last-good/refresh semantics, generated/vendored identity, and no
additional OpenSpec delta required because existing selection semantics are restored.
