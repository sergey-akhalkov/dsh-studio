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

- `reviews/ui/README.md` records the **interactive** production-CSS fixture (`dock-fixture.html`):
  exact `.dsh-owner-access-*` CSS from `src/client/index.tsx`, production DOM class/ARIA
  (`data-stale="true"` for any error including revoke error, body `id="owner-access-details"`
  matching `aria-controls`, `role="alert"`, disabled controls while revoking), DSH composer dock
  variables and dark/light tokens, real click handlers for Details/Collapse, Revoke, Retry,
  spawned-session link, and Escape+focus, with fixture-simulated network faults (poll failure,
  first revoke failure then successful Retry).
- The CDP capture script drove actual clicks and asserted each transition
  (`INTERACTIVE_FIXTURE_OK`): collapsed → Details expanded → poll failure auto-expand with
  stale dot/alert → Collapse keeps alert → Retry recovers to collapsed active → Revoke in flight
  (forced open, disabled toggle/revoke) → revoke failure danger alert + stale dot →
  Collapse keeps danger alert → Retry auto-expands/disabled in flight → confirmed revoke removes
  dock with revoked notice → light expanded → narrow 390px collapsed/expanded (single-column
  details, no horizontal overflow). Frame tables are in `reviews/ui/README.md`.
- `reviews/conformance.md` maps every proposal goal, delta requirement/scenario, design decision
  D1–D6, and approved variant C state to code, tests, and fixture evidence.
- **Historical open gap (owner-approved deferral; closed by Round 2 live verification below):**
  task 2.2 requires live DSH Desktop capture. The owner
  chose on 2026-12-30 to merge the implementation PR and release/rollout first, then capture live
  DSH frames with real Host `spawnedSessions` and `uiWorkspace.openSession` navigation. Tasks
  2.2, 2.3 and 2.5 stay open; `reviews/conformance.md` records the gap. Integration verdict is
  therefore FINDINGS until the live capture and re-review complete.

## GIF pass (task 2.6)

- `reviews/ui/dock-states.gif` — 1280×800, 9 frames, loop forever, 15.7s total, 486,732 bytes,
  SHA-256 `1594d06fc931bbaa9df541b257af1b52d85835c5cf99eb95848589c3e7f4e29e`. Frames captured by
  driving actual fixture clicks: collapsed active → expanded with spawned-session link/remote
  entry → poll failure auto-expanded with alert → collapsed while alert remains → revoke in
  flight disabled → revoke failure danger alert expanded → collapsed with danger alert + Retry →
  Retry auto-expanded in flight → confirmed revoke hidden dock with revoked notice. Inspected:
  readable, aligned with Goal/Timeline rows, error/Retry/forced-open/revoked feedback distinct, no
  clipping/overlap/secrets/unrelated data. No code changed for the GIF pass.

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

## Independent integration review (task 2.5)

### Round 1 — FINDINGS

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only session; preferred reviewer Codex, actual reviewer Codex (no fallback).
- **Session**: `/root` (no UUID exposed).
- **Reviewed Commit**: `ce3002c82e633a6991e10a98445bf57c76214fa4` (runtime tree `4fa92018`; fixture/README fixes since then are evidence/doc changes only).
- **Verdict**: FINDINGS (must-fix):
  1. Task 2.2 was checked without the required live DSH session evidence; fixture substituted for
     desktop capture without an approved requirement change; conformance D6/No-gap claims
     premature. **Resolution:** owner chose (2026-12-30) to keep live requirement and reorder:
     merge implementation PR → release/rollout → live capture and re-review. Tasks 2.2/2.3/2.5
     unchecked; conformance records the gap; this review remains FINDINGS until closed.
  2. Task 2.5/GIF did not demonstrate the user path: static frames with no Retry, re-expand, or
     recovery; fixture had no click handlers. **Fixed** in evidence update: interactive fixture
     with real click handlers + network-fault simulation; CDP-driven assertions; new 9-frame GIF
     (collapsed → expanded → stale auto-expand → collapse keeps alert → revoking → revoke failure
     → collapse keeps danger alert → Retry auto-expand → confirmed revoked hidden dock).
  3. Fixture mismatched production DOM: revoke-error lacked `data-stale`, body lacked `id` matched
     by `aria-controls`. **Fixed** in interactive fixture and recaptured frames/GIF; README
     updated to describe exact DOM/ARIA. CDP assertions verify stale dot for revoke error and
     `id === aria-controls`.
- Optional record fixes applied: conformance code-commit note now includes type-only `4fa92018`;
  "revoking keeps panel open" wording corrected; conformance frame references updated.
- Confirmed sound by reviewer: approved prototype identical to variant C; runtime bundle matches
  lane-reviewed hash; vendored copies match; spec/lane records, delivery planPr merge, gate logs,
  GIF parameters/hash and tree cleanliness; no new runtime-code defect found.

### Round 1 findings closure — live rollout verification (task 2.2)

- **Release**: interim RC `v11.0.0-rc137` published from tag `2f05282fc` after the owner approved
  the Hindsight interim trailer (`Hindsight-Interim-Release: owner-requested`); CI/release/index
  green (market index lists `11.0.0-rc137`); `pnpm dogfood` passed against a copy of the desktop
  profile.
- **Rollout**: desktop profile backed up to `.tmp/profile-backup-rc137-20261230-233452`; released
  `@dsh-studio/setup` `11.0.0-rc137` applied in-process via `plugin_manager` `install_bundle`
  (released commit spec); live profile package version `11.0.0-rc137`, live client bundle hash
  equals tested build (`7525809588C6DAFA209FCD70BA1C0485D62C11782292EF62B3527076A93BFC76`), host
  `owner-consent.js` includes `spawnedSessions`.
- **Live DSH Desktop verification** (`reviews/ui/live/README.md`): real `root_sessions_spawn`
  request `live-rc137-verification-2026-12-30` accepted by the live Host and created
  `session-ts-ad089e6b6ed0ab252b4e6ccb`; cropped live frames show dock collapsed aligned with
  Goal/OpenSpec rows (`live-collapsed.png`), `Details` click expanding inline details with
  `Spawned sessions → New session · 6ccb` (`live-expanded.png`), real click on the link navigating
  to the spawned session (`live-session-link-opened.png`), `Revoke access` click showing
  `Revoking…` with disabled controls (`live-revoking.png`), and dock absent after confirmed
  revocation (`live-revoked.png`). Network-fault stale/revoke-error feedback and narrow layout
  remain covered by the interactive production-CSS fixture and unit tests (faults were not
  injected into the live Host).
- Round 1 must-fix #2 (interactive fixture/GIF journey) and #3 (fixture DOM parity) were fixed
  before rollout; must-fix #1 (live evidence) is now addressed by the frames/record above.
  Conformance gap row replaced with live closure; tasks 2.2/2.3 checked; final PASS recorded below
  after round-2 independent review.

### Round 2 — PASS

- **Reviewer**: Codex (`subagent_codex`), independent read-only review, round 2; preferred reviewer
  Codex, actual reviewer Codex (no fallback).
- **Session**: `/root` (UUID not exposed).
- **Reviewed Commit**: 34afd1e3a2090eed41f2c94e712071df99b47af9
- **Verdict**: PASS
- **Findings**: none must-fix. Optional record clarifications applied: the historical open-gap
  paragraph is marked as superseded; live README `09:51` corrected to the visible `09:42`; live
  capture notes now state that the crop keeps a small related conversation fragment and that the
  child id is verified by the tool response rather than the cropped transition frame.
- **Closure of round-1 must-fix items**:
  1. Live evidence — closed: inspected all five live PNGs; dock aligned with Goal/OpenSpec,
     expands inline, shows `New session · 6ccb`, shows `Revoking…`, and disappears after revoke;
     child identity/action sequence confirmed by the operator record. Fixture-only coverage for
     network faults and 390px width explicitly accepted alongside live primary integration and
     existing tests, with limitations disclosed.
  2. Interactive fixture/GIF journey — closed: handlers for expand/collapse/Revoke/Retry/link/
     Escape; all nine GIF frames inspected showing error → collapse keeping Retry → retry with
     auto-expand → hidden panel; size/duration/SHA-256 match the record.
  3. Fixture DOM parity — closed: `data-stale` covers both errors; `aria-controls` matches body
     `id`; production CSS embedded verbatim; revoke-error capture shows warn indicator.
- **Checks performed**: compared proposal, delta scenarios, D1–D6, approved variant C, source and
  tests; inspected all PNGs, generated/vendored copies, conformance, tasks and delivery.json;
  bundle hash matches; runtime code unchanged since `4fa92018` (diff since release is records/
  evidence only); clean tree. Reviewer did not rerun build/tests/network.
- Tasks 2.2/2.3 marks justified; 2.5 ready to tick with this verdict. Ready for records-only PR.
