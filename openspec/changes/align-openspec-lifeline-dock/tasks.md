# Tasks

## 1. Align the OpenSpec life line dock

**Owns:** `packages/plugin-openspec/src/client/index.tsx` CSS,
`packages/plugin-openspec/test/life-line.test.ts`, and generated
`packages/plugin-openspec/lib/client.js` plus the setup-vendored copy.

- [x] 1.1 Add a failing CSS contract test in `packages/plugin-openspec/test/life-line.test.ts` for the Timeline composer-dock width formula and elevated menu surface on `.dsh-openspec-lifeline` and its `::before` layer, including `position: absolute`, `content: ''`, `inset: 0`, `border-radius: inherit`, `z-index: -1`, the menu background/backdrop tokens, and `pointer-events: none`. Confirm RED. Update only the `.dsh-openspec-lifeline` CSS block and the `font-weight` declaration in `.dsh-openspec-lifeline-brand` in `packages/plugin-openspec/src/client/index.tsx` to use the Timeline width/max-width/margin, elevated surface tokens, 13px/20px typography, and brand weight 500; keep all other content, actions, and state styles unchanged. Confirm GREEN with `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-openspec/test/life-line.test.ts --retry=0`, then run the bounded simplification pass and record its result.
- [x] 1.2 Rebuild generated output: `DSH_SKIP_UPDATE=1 node scripts/build.ts` and `DSH_SKIP_UPDATE=1 pnpm gen`; verify `DSH_SKIP_UPDATE=1 pnpm gen:check`, `DSH_SKIP_UPDATE=1 pnpm validate:repo`, and `openspec validate align-openspec-lifeline-dock`.
- [x] 1.3 Lane review — a fresh independent read-only reviewer checks task 1.1 against this proposal and design, the Timeline geometry/surface reference, and the CSS contract test; rendered evidence is captured in task 2.2 before integration review. Record PASS or blockers in `openspec/changes/align-openspec-lifeline-dock/reviews/lane-1.md`.

## 2. Final serial delivery group

- [ ] 2.1 Seam pass — run a bounded pass over the merged diff to remove duplicate or redundant CSS/rules; record the result in `openspec/changes/align-openspec-lifeline-dock/reviews/integration-review.md`.
- [ ] 2.2 Rendered evidence — capture the OpenSpec life line next to the Timeline dock at desktop and narrow viewports in light and dark themes; record the commit, viewport/theme, and comparison with Timeline geometry/surface, legibility, and contrast in `openspec/changes/align-openspec-lifeline-dock/reviews/ui/README.md`; fix visible gaps.
- [ ] 2.3 Conformance — map the proposal goals, design decisions, and rendered states to code, tests, and evidence in `openspec/changes/align-openspec-lifeline-dock/reviews/conformance.md`; fix gaps before the gate.
- [ ] 2.4 Full gate — run `DSH_SKIP_UPDATE=1 pnpm check`, `DSH_SKIP_UPDATE=1 pnpm gen:check`, `DSH_SKIP_UPDATE=1 pnpm validate:repo`, `DSH_SKIP_UPDATE=1 pnpm verify:changed`, `git diff --exit-code`, and `openspec validate --specs` on the pinned tree; record exact results in `openspec/changes/align-openspec-lifeline-dock/reviews/integration-review.md`.
- [ ] 2.5 Integration review — a fresh independent read-only reviewer checks the combined tree after the lane review and full gate, the CSS/tokens against Timeline and the house dock family, the rendered evidence, and the conformance matrix; records PASS or blockers in `openspec/changes/align-openspec-lifeline-dock/reviews/integration-review.md`.
- [ ] 2.6 GIF pass — record and inspect a sanitized GIF of the OpenSpec life line states on the final tree under `openspec/changes/align-openspec-lifeline-dock/reviews/ui/`; check alignment, spacing, typography, copy, and feedback; fix findings, rerun checks, and repeat integration review if code changes.
- [ ] 2.7 PR handoff — before opening the implementation PR, fetch `origin/main`, merge or rebase it into the working branch, resolve conflicts, rerun affected checks and the integration review if code or base changed, push, open the PR with the change link, lane/integration reviews, gate results, GIF and deferred findings, and confirm `gh pr view --json mergeable,mergeStateStatus` reports no merge conflicts; do not merge, enable auto-merge, release, or deploy.
