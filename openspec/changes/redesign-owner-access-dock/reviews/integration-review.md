# Integration Review — redesign-owner-access-dock

## Bounded simplification pass (task 1.1)

- **Result:** no safe simplification available. The dock uses the exact composer-dock geometry
  (single centered width axis, four dock insets, elevated menu surface) already shipped by Goal and
  the OpenSpec life line; the disclosure logic is two small exported predicates
  (`shouldAutoExpandOwnerAccess`, `shouldCloseOwnerAccessOnEscape`) shared by the component and its
  tests; the spawned-session mapping is one helper (`ownerAccessSessionEntries`) covering local
  links, plain-text navigation fallback, untitled labels, and remote children; the Host view filter
  is one `lineageChildren(...).filter(campaign)` projection with the four sanitized fields. No
  duplicate selectors, tokens, or redundant state/adapters remain to remove without diverging from
  the approved variant C prototype or weakening the boundary.

## Seam pass (task 2.1)

- Inspected the merged diff `e00cef7992f52f880f0e38b724b8ef6718ff5ac1..507642662f552290a5ff255887fefaf0f2874f56`
  (source, tests, README, generated client and setup copy, task/review files). The implementation
  has one dock component, one pure spawned-session projection helper, two pure disclosure
  predicates used by the component and tests, and one Host lineage projection. No duplicate CSS
  rules, states, adapters, or unused old classes remain; the earlier chip/popover rules and the
  `details.close` close-button path were removed from the component. The only post-lane repair
  (50764266) removed the trailing separator from the plain-text fallback and was reviewed in lane
  round 2. No further safe seam-pass code changes were made.

Post-lane type-only repair `4fa920181989e619226784b46de0d5ae4cb28137` fixed `tsconfig.check`
errors (DOM vs React `KeyboardEvent` type; test `PollerState.grant` type). It produced a
byte-identical `lib/client.js` (SHA-256 `7525809588C6DAFA209FCD70BA1C0485D62C11782292EF62B3527076A93BFC76`),
so the lane-reviewed runtime bundle is unchanged.

## Rendered evidence and conformance (tasks 2.2 and 2.3)

- `reviews/ui/README.md` records the production-CSS fixture harness (exact `.dsh-owner-access-*`
  CSS from `src/client/index.tsx`, production DOM class/ARIA structure, DSH composer dock
  variables and dark/light tokens), eight 1440×900/390×844 state captures plus the revoked frame,
  alignment against mock Goal/Timeline rows, and the intentional differences from the approved
  variant C prototype.
- Observed results: collapsed row matches Goal/Timeline width/edges and stays one 36px header;
  expanded body shows two-column details, local spawned-session link, remote child with node
  label, note, and in-panel revoke; narrow 390px shows single-column details with no horizontal
  overflow; stale and revoke-error alerts + Retry remain visible while collapsed; revoking state
  keeps the body open with disabled toggle/button; light theme readable; revoked frame shows no
  dock. No visible defects found after the lane fallback repair.
- Limitation: the live DSH Desktop profile was not modified pre-release; live rollout verification
  (real `uiWorkspace.openSession` navigation and profile capture) is performed after the release
  rollout. The fixture uses the exact production CSS/DOM and DSH dock variables/tokens.
- `reviews/conformance.md` maps every proposal goal, delta requirement/scenario, design decision
  D1–D6, and approved variant C state to code, tests, and rendered evidence; no gap rows remain.

## GIF pass (task 2.6)

- `reviews/ui/dock-states.gif` — 1280×800, 6 frames, loop forever, 12.2s total, 298,163 bytes,
  SHA-256 `d580199c7f8b429212bd2cf3a3dfdb844ecd0565b13d9778c305356c4da7a8e8`. Sequence:
  collapsed active → expanded with spawned-session links → revoking → stale alert (collapsed)
  → revoke-error alert (collapsed) → revoked hidden dock. Inspected frames: readable, aligned
  with Goal/Timeline rows, feedback/recovery distinct, no clipping/overlap/secrets/unrelated data.
  No code changed for the GIF pass.

## Full gate (task 2.4)

Run on code tree `4fa920181989e619226784b46de0d5ae4cb28137` with `DSH_SKIP_UPDATE=1`; DSH pin
`0.4.0-rc.2`:

| Command | Result | Observed output |
| --- | --- | --- |
| `pnpm check` | exit 0 | typecheck + lint + build (27 packages, 12 client bundles) + tests: 338 passed / 1 skipped files, 4293 passed / 5 skipped tests (150.8s). |
| `pnpm gen:check` | exit 0 | 998 generated files match (27 plugins, 1 library). |
| `pnpm validate:repo` | exit 0 | 2461 files scanned, 27 plugin packages, AGENTS.md 13275 bytes, no problems. |
| `pnpm verify:changed` | exit 0 | static checks + affected-module Vitest: 338 passed / 1 skipped files, 4293 passed / 5 skipped tests (160.8s). |
| `git diff --exit-code` | exit 0 after records commit | clean tracked tree with final records (the in-flight gate check ran while review records were being edited; rerun after commit). |
| `openspec validate --specs` | exit 0 | Totals: 33 passed, 0 failed. |
