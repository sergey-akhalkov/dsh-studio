# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any guidance, source, asset or generated-output edit.

## 1. Native guidance, theme asset and generated outputs

**Owns:** `packages/plugin-openspec/assets/guidance/explore-context.md`,
`packages/plugin-openspec/assets/themes/design-diff.json`,
`packages/plugin-openspec/src/host/explore-guidance.ts`,
`packages/plugin-openspec/src/host/skills.ts`, `packages/plugin-openspec/package.json`,
`packages/plugin-openspec/test/explore-guidance.test.ts`,
`packages/plugin-openspec/test/skill-provider.test.ts`,
`packages/plugin-openspec/test/design-theme.test.ts`,
`packages/plugin-openspec/lib/**`, `packages/setup/**`

- [x] 1.1 Test first, then implement and simplify: add failing assertions in
  `packages/plugin-openspec/test/explore-guidance.test.ts` for the native AM design-document
  bullet, the C4-as-convention rule, semantic colors and unsupported changed-link/class/sequence
  claims, the warning-token collision (blue warnings are not change markers and color alone does
  not carry severity), plus the runtime `design-diff` theme path in the delivered guidance; add assertions in
  `packages/plugin-openspec/test/skill-provider.test.ts` that only the delivered Explore guidance
  carries the theme path and that it stays before the adapter note; add
  `packages/plugin-openspec/test/design-theme.test.ts` for the published JSON asset, its
  light/dark token sets, green/blue/red role values, and the package `files` entry. Run
  `pnpm exec vitest run packages/plugin-openspec/test/explore-guidance.test.ts packages/plugin-openspec/test/skill-provider.test.ts packages/plugin-openspec/test/design-theme.test.ts`
  and expect RED. Then add `assets/themes/design-diff.json` copied unchanged from the approved
  reference, add the guidance rules, list the asset in `package.json` `files`, append the resolved
  runtime asset path in `explore-guidance.ts`, and make `skills.ts` use that shared loader for
  Explore only. Rerun the three suites until PASS. Apply a bounded simplification pass after GREEN:
  remove removable paths, state, duplication or unnecessary adapters, keep behavior, contracts and
  tests, record `no safe simplification` if none exists, and rerun the suites after any change.
- [x] 1.2 Regenerate compiled and setup-vendored outputs with `node scripts/build.ts` and
  `node scripts/generate.ts`; verify `node scripts/generate.ts --check`, `pnpm validate:repo`,
  `pnpm exec biome check` on every touched source, test, asset and generated file, and the three
  affected Vitest suites all pass. Confirm the approved reference files are unchanged in the diff.
- [x] 1.3 Lane review — a fresh read-only reviewer checks tasks 1.1 and 1.2 against the delta spec
  and design, confirms native-component constraints, theme asset/path delivery, manifest/vendored
  presence, generated-output freshness and test evidence, and records PASS or blockers in
  `openspec/changes/explore-am-design-docs/reviews/lane-1.md`.

## 2. Final verification and delivery

**Owns:** `openspec/changes/explore-am-design-docs/**`

- [ ] 2.1 Change-scoped seam pass — inspect the combined diff for duplicate guidance, state, rules
  or unnecessary wiring introduced by this change; remove them while keeping behavior, contracts
  and tests green; allow `no safe simplification`. If tracked guidance, source or assets change,
  regenerate outputs and rerun the affected checks and lane review; add no artifact or gate.
- [ ] 2.2 Final rendered evidence — using the final built/vendored plugin output and its shipped
  `design-diff` asset path, install the theme into a scratch `AM_HOME` under
  `<workspace>/.tmp/answers/.am` and render a small verification report with the installed
  `answer-me-with-html` 0.6.6 following the updated guidance. Save the rendered HTML, screenshots
  and a `README.md` under `openspec/changes/explore-am-design-docs/reviews/ui/` naming the
  implementation commit, viewport, theme and each scenario: explorer levels and the return path,
  Before / Changes / After, neutral `class`/`sequence`, marker-capable `state`/`er` and the blue
  warning callout. Check readability, clipping, overlap, every demonstrated state and the return
  path; record any limit or defect. Do not edit the approved reference and add no visual runner.
- [ ] 2.3 Conformance — map every delta requirement and scenario, proposal goal and design
  decision to guidance, theme asset, source, tests, check evidence and the final rendered evidence
  in `reviews/ui/`, including the approved reference paths and states/flows, and record the matrix in
  `openspec/changes/explore-am-design-docs/reviews/conformance.md`.
- [ ] 2.4 Full gate — run `pnpm verify:changed` (static checks plus affected package tests,
  including the setup suite selected by the plugin manifest change); before committing generated
  outputs confirm `pnpm build` leaves no diff and `pnpm gen:check` passes; rerun affected checks
  and review if guidance, code, base or generated inputs change. Because the plugin manifest change
  requires the composed setup checks, also run `pnpm validate:composition` and
  `pnpm validate:installer`; record every command result in
  `openspec/changes/explore-am-design-docs/reviews/full-gate.md`. If code, guidance or generated
  inputs change, regenerate the final rendered evidence and rerun the affected checks and review.
- [ ] 2.5 Integration review — a fresh read-only reviewer checks the combined tree, the
  conformance matrix, the final rendered evidence in `reviews/ui/` and the approved reference
  (including all approved levels, states/flows and the warning-token limitation); it compares the
  evidence with the reference and blocks PASS on missing evidence, unavailable inspection or an
  unexplained visual difference. Record PASS or blockers in
  `openspec/changes/explore-am-design-docs/reviews/integration-review.md`.
- [ ] 2.6 GIF — this change adds guidance and a renderer data asset only, with no new visible
  runtime behavior in this repository; record that a GIF is not applicable, pointing to the
  approved self-contained reference pages in `design/approved/` for the rendered examples, in
  `openspec/changes/explore-am-design-docs/reviews/gif-evidence.md`.
- [ ] 2.7 PR — only after owner authorization to publish, fetch the target branch and update the
  working branch from it, rerun required checks and renew integration review if code, guidance or
  base changed, push and open the PR with the change link, review records, gate results and GIF
  explanation; confirm no merge conflicts before completion. Leave merge, spec sync and archive
  to the owner.

## Workflow follow-up

- After merge, sync the delta spec into `openspec/specs/openspec-explore/spec.md` and archive the
  change; both remain owner-owned.
