# Tasks

## 1. Redesign the owner-access dock as an inline disclosure

**Owns:** `packages/plugin-session-tools/src/client/index.tsx`,
`packages/plugin-session-tools/src/host/types.ts`,
`packages/plugin-session-tools/src/host/owner-consent.ts`,
`packages/plugin-session-tools/test/client/client.test.ts`,
`packages/plugin-session-tools/test/host/owner-access.test.ts`,
`packages/plugin-session-tools/test/host/owner-consent.test.ts`,
`packages/plugin-session-tools/README.md` (if it names the popover interaction), and generated
`packages/plugin-session-tools/lib/client.js` plus the setup-vendored copy.

- [x] 1.1 Add a failing contract test in `packages/plugin-session-tools/test/client/client.test.ts`
  covering the approved variant C: full-width composer-dock geometry (centered width/max-width
  using `--dsh-composer-side-clearance` and four `--dsh-composer-dock-inset` values), elevated menu
  surface with `::before`, inline disclosure button (`Details`/`Collapse`, `Подробнее`/`Свернуть`,
  chevron) and inline details/Revoke markup, plus absence of the old popover layer/close button.
  Add Host coverage that the owner-access view includes only the selected session's direct
  owner-consent children in `spawnedSessions` with sanitized fields and omits automation/child
  campaign children. Confirm RED (the old built `lib/client.js` lacks the new dock contract and
  `lib/` lacks the sparse build until the build step below). Replace the chip + popover CSS/component in
  `packages/plugin-session-tools/src/client/index.tsx` with the variant C dock: compact header row
  (dot, title, remaining time, used/total, disclosure button), inline details grid (Target,
  Remaining, Used, Limits; single column at narrow widths with sufficient specificity), spawned
  sessions list (local link buttons calling `uiWorkspace.openSession`, plain-text fallback when
  `uiWorkspace` is unavailable, untitled fallback, remote entries as non-clickable node-labeled
  text, hidden when empty), descendant note, inline error
  alert outside the collapsible body with Retry, and the Revoke button inside the panel. Implement
  the D3 disclosure rules: auto-expand on revocation start and new poll/revoke failure; allow
  collapse during stale/revoke-error while alert+Retry stay visible; keep expanded and disable
  toggle while revoking; Escape closes and returns focus to the toggle when not revoking. Add
  client tests for Escape/focus behavior (or the exported disclosure state contract) and for the
  missing-navigation plain-text fallback.
  Extend `OwnerAccessView`/`OwnerConsentService.view` with `spawnedSessions` from
  `authority.lineageChildren` filtered to direct `owner-consent` campaign children. Add the new
  EN/RU labels; keep poller/revoke logic and slot registration unchanged. Add the spawn-link
  cases to client tests. Rebuild the client bundle **before** running the built-bundle tests:
  `DSH_SKIP_UPDATE=1 node scripts/build.ts`; confirm GREEN with
  `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-session-tools/test/client/client.test.ts packages/plugin-session-tools/test/host/owner-access.test.ts packages/plugin-session-tools/test/host/owner-consent.test.ts --retry=0`;
  run the bounded simplification pass and record its result.
- [x] 1.2 Generate the vendored setup copy and check consistency: `DSH_SKIP_UPDATE=1 pnpm gen`;
  verify `DSH_SKIP_UPDATE=1 pnpm gen:check`,
  `DSH_SKIP_UPDATE=1 pnpm validate:repo`, and `openspec validate redesign-owner-access-dock`.
- [x] 1.3 Lane review — a fresh independent read-only reviewer (Codex preferred) checks task 1.1
  against this proposal and design, the approved variant C prototype and composer-dock reference,
  and the contract test. Record PASS or blockers in
  `openspec/changes/redesign-owner-access-dock/reviews/lane-1.md`.

## 2. Final serial delivery group

- [x] 2.1 Seam pass — run a bounded pass over the diff to remove duplicate or redundant CSS/rules;
  record the result in
  `openspec/changes/redesign-owner-access-dock/reviews/integration-review.md`.
- [x] 2.2 Rendered evidence — capture the redesigned dock in the live DSH session (collapsed and
  expanded including spawned-session links, plus stale/revoke feedback) next to Goal/OpenSpec dock
  rows, and required narrow-width evidence (≤390px viewport in a local fixture with DSH composer
  variables if live narrow capture is unavailable); verify two-column desktop and single-column
  narrow details grid; record commit, viewport, alignment, legibility, and comparison in
  `openspec/changes/redesign-owner-access-dock/reviews/ui/README.md`; fix visible gaps.
- [x] 2.3 Conformance — map the proposal goals, design decisions D1–D6, and every approved
  variant C state to code, tests, and evidence in
  `openspec/changes/redesign-owner-access-dock/reviews/conformance.md`; fix gaps before the gate.
- [x] 2.4 Full gate — run `DSH_SKIP_UPDATE=1 pnpm check`, `DSH_SKIP_UPDATE=1 pnpm gen:check`,
  `DSH_SKIP_UPDATE=1 pnpm validate:repo`, `DSH_SKIP_UPDATE=1 pnpm verify:changed`,
  `git diff --exit-code`, and `openspec validate --specs` on the pinned tree; record exact results
  in `openspec/changes/redesign-owner-access-dock/reviews/integration-review.md`.
- [ ] 2.5 Integration review — a fresh independent read-only reviewer (Codex preferred) checks the
  combined tree after the lane review and full gate, the CSS/tokens against the house dock family
  and approved variant C, the rendered evidence, and the conformance matrix; records PASS or
  blockers in `openspec/changes/redesign-owner-access-dock/reviews/integration-review.md`.
- [x] 2.6 GIF pass — inspect the live path and record a sanitized GIF of the redesigned dock in
  `openspec/changes/redesign-owner-access-dock/reviews/ui/` showing collapsed → expanded → revoking/revoked
  and error/retry; check alignment, spacing, controls, and feedback; fix findings, rerun checks,
  and repeat integration review if code changes.
- [ ] 2.7 PR handoff — before opening the implementation PR, fetch `origin/main`, merge or rebase
  it into the working branch, resolve conflicts, rerun affected checks and the integration review
  if code or base changed, push, open the PR with the change link, lane/integration reviews, gate
  results, GIF and deferred findings, and confirm `gh pr view --json mergeable,mergeStateStatus`
  reports no merge conflicts; do not merge, enable auto-merge, release, or deploy.
