# Tasks

## 1. Redesign the owner-access dock as an inline disclosure

**Owns:** `packages/plugin-session-tools/src/client/index.tsx`,
`packages/plugin-session-tools/test/client/client.test.ts`,
`packages/plugin-session-tools/README.md` (if it names the popover interaction), and generated
`packages/plugin-session-tools/lib/client.js` plus the setup-vendored copy.

- [ ] 1.1 Add a failing contract test in `packages/plugin-session-tools/test/client/client.test.ts`
  covering the approved variant C: full-width composer-dock geometry (centered width/max-width
  using `--dsh-composer-side-clearance` and four `--dsh-composer-dock-inset` values), elevated menu
  surface with `::before`, inline disclosure button (`Details`/`Collapse`, `Подробнее`/`Свернуть`,
  chevron) and inline details/Revoke markup, plus absence of the old popover layer/close button.
  Confirm RED. Replace the chip + popover CSS/component in
  `packages/plugin-session-tools/src/client/index.tsx` with the variant C dock: compact header row
  (dot, title, remaining time, used/total, disclosure button), inline details grid (Target,
  Remaining, Used, Limits), descendant note, inline error alert with Retry, and the Revoke button
  inside the panel; add the new EN/RU labels; keep poller/revoke logic and slot registration
  unchanged. Confirm GREEN with `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-session-tools/test/client/client.test.ts --retry=0`; run the bounded simplification pass and record its result.
- [ ] 1.2 Rebuild generated output: `DSH_SKIP_UPDATE=1 node scripts/build.ts` and
  `DSH_SKIP_UPDATE=1 pnpm gen`; verify `DSH_SKIP_UPDATE=1 pnpm gen:check`,
  `DSH_SKIP_UPDATE=1 pnpm validate:repo`, and `openspec validate redesign-owner-access-dock`.
- [ ] 1.3 Lane review — a fresh independent read-only reviewer (Codex preferred) checks task 1.1
  against this proposal and design, the approved variant C prototype and composer-dock reference,
  and the contract test. Record PASS or blockers in
  `openspec/changes/redesign-owner-access-dock/reviews/lane-1.md`.

## 2. Final serial delivery group

- [ ] 2.1 Seam pass — run a bounded pass over the diff to remove duplicate or redundant CSS/rules;
  record the result in
  `openspec/changes/redesign-owner-access-dock/reviews/integration-review.md`.
- [ ] 2.2 Rendered evidence — capture the redesigned dock in the live DSH session (collapsed and
  expanded, plus stale/revoke feedback and narrow viewport where available) next to Goal/OpenSpec
  dock rows; record commit, viewport, alignment, legibility, and comparison in
  `openspec/changes/redesign-owner-access-dock/reviews/ui/README.md`; fix visible gaps.
- [ ] 2.3 Conformance — map the proposal goals, design decisions D1–D5, and every approved
  variant C state to code, tests, and evidence in
  `openspec/changes/redesign-owner-access-dock/reviews/conformance.md`; fix gaps before the gate.
- [ ] 2.4 Full gate — run `DSH_SKIP_UPDATE=1 pnpm check`, `DSH_SKIP_UPDATE=1 pnpm gen:check`,
  `DSH_SKIP_UPDATE=1 pnpm validate:repo`, `DSH_SKIP_UPDATE=1 pnpm verify:changed`,
  `git diff --exit-code`, and `openspec validate --specs` on the pinned tree; record exact results
  in `openspec/changes/redesign-owner-access-dock/reviews/integration-review.md`.
- [ ] 2.5 Integration review — a fresh independent read-only reviewer (Codex preferred) checks the
  combined tree after the lane review and full gate, the CSS/tokens against the house dock family
  and approved variant C, the rendered evidence, and the conformance matrix; records PASS or
  blockers in `openspec/changes/redesign-owner-access-dock/reviews/integration-review.md`.
- [ ] 2.6 GIF pass — inspect the live path and record a sanitized GIF of the redesigned dock in
  `openspec/changes/redesign-owner-access-dock/reviews/ui/` showing collapsed → expanded → revoking/revoked
  and error/retry; check alignment, spacing, controls, and feedback; fix findings, rerun checks,
  and repeat integration review if code changes.
- [ ] 2.7 PR handoff — before opening the implementation PR, fetch `origin/main`, merge or rebase
  it into the working branch, resolve conflicts, rerun affected checks and the integration review
  if code or base changed, push, open the PR with the change link, lane/integration reviews, gate
  results, GIF and deferred findings, and confirm `gh pr view --json mergeable,mergeStateStatus`
  reports no merge conflicts; do not merge, enable auto-merge, release, or deploy.
