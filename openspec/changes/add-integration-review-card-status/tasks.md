# Tasks

## 1. Engine summary — `packages/plugin-workflows/src/host/review-status.ts`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/test/review-status.test.ts`

- [x] 1.1 Add the optional `integration` unit to `ChangeReviewSummary` and fill it in `reviewSummary` from the integration record, validating its rule, change, phase, and scope as `readSpecState` does, and marking it current with the archive gate's two digest branches (a scoped `scopeDigest` comparison when the record carries one, otherwise the full reviewed-input tree digest); verify `review-status.test.ts` covers a current scoped PASS, a current legacy full-tree PASS, a current FINDINGS, a current ERROR, a stale PASS, a missing record, an incomplete plan, and a missing or unowned definition, and that the existing `spec` and `tasks` units keep their exact shape.
- [x] 1.2 Wire the service closure in `index.ts` to resolve the installed `integration-review` definition and its resolved ownership and pass its record evidence, or undefined, into the summary; verify a host-wiring test emits the unit for an owned definition and omits it for an absent, foreign, or disabled definition.
- [x] 1.3 Keep the summary additive and silent on every failed condition: no field when the plan is incomplete, the definition is absent or unowned, or the record read fails; return not run only for a confirmed absent record and omit the unit for an unreadable or oversized record; verify the existing summary tests pass unchanged and malformed, unreadable, or oversized records omit only the unit.

## 2. Client card — `packages/plugin-openspec/src/client/panel.ts`, `packages/plugin-openspec/src/client/index.tsx`, `packages/plugin-openspec/test/panel.test.ts`, `docs/plugins.md`

- [x] 2.1 Decode the optional integration unit in `panel.ts`, dropping a malformed unit but keeping the row; verify `panel.test.ts` decodes a valid unit and keeps the row for a malformed field.
- [x] 2.2 Render the settled integration unit after the whole-spec unit with the five labels, the dot grammar, the tooltips, and the repair buttons, and keep the live unit replacing only its own unit; verify the labels, the ordering, the passed unit not being a button, and a live integration entry suppressing the settled one.
- [x] 2.3 Add the integration repair drafts naming `definitionId: "integration-review"` for start, refresh, fix, and retry; verify each draft text and that a click fills the composer draft without submitting.
- [x] 2.4 Update the OpenSpec panel section of `docs/plugins.md` with the settled integration labels, the obligation condition, and the live/settled naming; verify the page states no behavior the code does not have.

## 3. Generated output and integration check — `packages/plugin-openspec/lib/**`, `packages/plugin-workflows/lib/**`, `packages/setup/**`

- [x] 3.1 Run `pnpm build` and `pnpm gen`, and commit the regenerated `lib/**` and the vendored `packages/setup/**` copy; verify `pnpm gen:check` and `git diff --exit-code` show no drift.
- [x] 3.2 Run the two test files, the typecheck, and Biome for both packages; verify green.
- [x] 3.3 Run `pnpm check`; verify green or triage every failure as a flake or an owned defect, and record the measured cold-read cost in `design.md`.
  - Gate passed at `572aa1eae` on 2026-12-18: `pnpm check` exit 0 (typecheck, lint, build; 395 test
    files, 8570 passed, 17 skipped). `design.md` records the controlled cold-service measurement at
    `705c5624c` (integration option p50 19,193.9 ms, p95 32,575.1 ms; baseline p50 225.4 ms, p95
    389.4 ms) and the honest 2026-12-17 re-measurement attempt at `15e5cb007` blocked by host load.

## 4. Follow-up — align `current` with committed inputs

- [x] 4.1 Align the integration summary `current` with the archive gate: for a standard `PASS` reuse `verifyIntegrationCoverage` and `conflictObligationStatus` from `packages/plugin-workflows/src/host/merge-authorization.ts` so reviewer binding, scoped or full digest, a verified clean base update, and an outstanding `review-required` conflict resolution match the gate; after a clean base update require the current change-artifact digest and reviewed worktree to match the resulting branch head as a card-only check that is stricter than the commit-bound archive check; keep separate digest-based currentness for `FINDINGS` and `ERROR` and the `reviewedRevisionError` committed-input check for a record carrying `reviewedHead`; verify `packages/plugin-workflows/test/review-status.test.ts` covers a clean base update changing an owned path versus a committed or uncommitted self edit with a paired assertion that `verifyIntegrationCoverage` stays true while `reviewSummary` is outdated for the same uncommitted edit, an uncommitted `design.md` or `owns` edit after that update, a new conflict that stays outdated until a resolution commit covers it, a committed implementation edit followed by a restored worktree for both `FINDINGS` and `ERROR` with scoped and full digests, a reviewer-binding mismatch, a not-contained or invalid `reviewedHead`, an unchanged reviewed revision, and a record without `reviewedHead`.
- [x] 4.2 After the source changes, run `pnpm build` and `pnpm gen`, commit the regenerated `packages/plugin-workflows/lib/**` and vendored `packages/setup/**` copies, and verify `pnpm gen:check` and `git diff --exit-code` show no drift.

## Workflow follow-up

- Run the task reviews per section and the integration review during apply; a checked task needs a committed `reviews/<taskId>.json` PASS.
- Sync the delta into `openspec/specs/openspec-panel/spec.md` and archive after the reviews; run `pnpm reviews:check --change add-integration-review-card-status` before archiving.
- Release only when the owner asks; batch the release with the other verified changes.
