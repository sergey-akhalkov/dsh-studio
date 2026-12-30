# Conformance — redesign-owner-access-dock

Code commit: `507642662f552290a5ff255887fefaf0f2874f56` (final code/tests/generated/README; later
commits are task/review/evidence records only). Base: `e00cef7992f52f880f0e38b724b8ef6718ff5ac1`.

## Proposal goals → implementation / tests / evidence

| Goal | Status | Evidence |
| --- | --- | --- |
| Full-width dock matching Goal/Timeline geometry and elevated menu surface | met | `packages/plugin-session-tools/src/client/index.tsx` `.dsh-owner-access-dock` + `::before`; contract test asserts width/max-width/margin/surface tokens; `reviews/ui/dock-desktop-collapsed.png`, `dock-desktop-expanded.png` compare row width/edges with mock Goal/Timeline rows. |
| Compact header with dot, title, remaining time, usage, Details/Collapse disclosure with chevron | met | `.dsh-owner-access-head`, `.dsh-owner-access-toggle`, chevron SVG, `aria-expanded`/`aria-controls`, disabled while revoking; contract test + `dock-desktop-collapsed.png`/`expanded.png`/`narrow-collapsed.png`. |
| Inline expanded details (two-column desktop, single column narrow), note, Revoke inside panel | met | `.dsh-owner-access-body`, `.dsh-owner-access-details` grid + `@media (max-width:720px)` single column, `.dsh-owner-access-revoke`; contract test + all expanded screenshots (`dock-desktop-expanded.png`, `dock-narrow-expanded.png`). |
| Spawned-session links: local open via `uiWorkspace.openSession`, untitled fallback with short id, remote non-clickable node label, hidden when empty | met | `ownerAccessSessionEntries`, `apply` resolves optional `ctx.get('uiWorkspace').openSession` and `resolveSessionTitle`; tests in `client.test.ts` cover local open call, untitled `New session · ld-2`/`te-3`, remote `Office PC` without open, missing navigation plain-text fallback, empty list; fixture `dock-desktop-expanded.png` shows local link and remote entry. |
| Host view includes only direct owner-consent children with sanitized fields | met | `OwnerAccessSpawnedSession` in `host/types.ts`; `OwnerConsentService.view` filters `lineageChildren(grant.sessionId)` by `campaign === OWNER_CONSENT_CAMPAIGN` and maps only four fields; `owner-access.test.ts` new test verifies direct local child, remote child, exclusion of automation-campaign legacy child, grandchild, and other session's child. |
| Disclosure/error recovery rules (auto-expand on new error/revoke start; collapse keeps alert+Retry; revoked keeps panel open/disabled toggle; Escape focus; later failure re-expands) | met | `shouldAutoExpandOwnerAccess`, `shouldCloseOwnerAccessOnEscape`, React effects in `OwnerAccessDock`; unit tests cover transitions; fixture `dock-desktop-stale.png`/`revoke-error.png` show alert+Retry in collapsed state, `dock-desktop-revoking.png` shows expanded/disabled state; approved prototype CDP run verified interactive transitions including Escape focus and re-expansion. |
| EN/RU copy labels and behavior preservation | met | EN/RU dictionaries include `details.expand/collapse/used/sessions/sessionUntitled/openSession`; client tests assert both locales and `Использовано`; existing registration, approval-card, poller, revoke, expiry, stale-response tests remain green (3 files / 59 tests). Slot id/order unchanged; Host routes/auth/revoke unchanged. |

## Delta spec requirements/scenarios (`owner-spawn-consent`)

| Requirement / scenario | Status | Evidence |
| --- | --- | --- |
| Owner-wide owner-access routes — unauthenticated/non-owner refused | met | Existing route admission tests in `packages/plugin-session-tools/test/host/owner-access.test.ts`; route code unchanged (`owner-access.ts`). |
| Owner-wide owner-access routes — authenticated owner selects another session, excludes automation/child grants | met | Existing test `supports owner-wide selection...`; view still filters grant source/campaign and now returns `spawnedSessions` for the selected session only. |
| Owner-wide owner-access routes — view lists only owner-consent children of the selected session (new scenario) | met | New route test `lists only direct owner-consent children...` (direct local/remote included with only 4 fields; legacy automation-campaign child, grandchild, other session excluded); implementation in `OwnerConsentService.view`. |
| Active access visibility and recovery — active access visible | met | `OwnerAccessDock` render + contract test + `dock-desktop-collapsed.png`/`expanded.png`; header shows remaining/usage, details shows target/limits/spawned sessions/Revoke in place. |
| Active access visibility and recovery — spawned sessions open from details | met | `ownerAccessSessionEntries` unit test (local open, title, untitled, remote non-link) + fixture expanded frame; `apply` injects `uiWorkspace.openSession` only when service present. |
| Active access visibility and recovery — session navigation unavailable | met | Unit test `maps spawned sessions to local links, plain-text fallback...` verifies no `open` handler without `openSession`; component renders `.dsh-owner-access-session-remote` plain text without trailing separator (lane round 2); `apply` omits `openSession` prop in test without `uiWorkspace`. |
| Active access visibility and recovery — owner revokes access | met | Existing poller revoke tests; component disables toggle/revoke while `revoking`, shows `Revoking…`, hides when `grant === null`; fixture `dock-desktop-revoking.png`; post-revoke hidden state covered by poller tests. |
| Active access visibility and recovery — access expires or absent | met | Existing poller tests for local expiry/hide and no grant; component returns `null` for absent grant. |
| Active access visibility and recovery — polling or revocation fails | met | Existing poller tests for last-known state/error/retry; auto-expand helpers tested; alert+Retry rendered outside collapsible body and shown in `dock-desktop-stale.png`/`dock-desktop-revoke-error.png`; Revoke retry enters `revoking` which forces expanded+disabled toggle; stale responses ignored by poller sequence guard. |

## Design decisions D1–D6

| Decision | Status | Evidence |
| --- | --- | --- |
| D1 full-width composer-dock geometry/surface | met | `.dsh-owner-access-dock` + `::before`; contract test; collapsed/expanded screenshots vs Goal/Timeline rows. |
| D2 compact header | met | `.dsh-owner-access-head`/title/meta/toggle/disclosure; screenshots; unit tests for labels/aria. |
| D3 inline disclosure replaces popover; error outside body; auto-expand rules; revoke forced open; narrow grid; Escape/focus | met | Component/effects/helpers, CSS media query, contract and helper tests, fixture frames, approved-prototype CDP verification; old popover/chip/close CSS and markup absent (contract test asserts absence). |
| D4 keep APIs/behavior; add labels | met | Slot registration `dsh-studio-session-tools-owner-access`/order 40/session inject preserved; poller/routes/revoke logic unchanged (existing tests green); dictionaries assertions. |
| D5 spawned-session links Host→Client, sanitized, optional navigation, fallbacks | met | Host types/view/test; client parser/helper/inject/component/tests; fixture expanded frame with local link + remote entry. |
| D6 tests and evidence | met | 59 affected tests pass; contract test covers CSS/DOM/labels/absence of old popover; host route test; rendered fixture frames/README; GIF pass recorded in `integration-review.md` after it runs. |

## Approved variant C states → evidence

| State | Status | Evidence |
| --- | --- | --- |
| Collapsed active (one compact row) | met | `dock-desktop-collapsed.png`, `dock-narrow-collapsed.png`; default `open=false`, resets on session change. |
| Expanded active (details grid + spawned sessions + note + Revoke) | met | `dock-desktop-expanded.png`, `dock-narrow-expanded.png`, `dock-desktop-light-expanded.png`; helper/component code. |
| Revoking (forced open, disabled toggle, in-flight label) | met | `dock-desktop-revoking.png`; component `expanded = open || revoking`, disabled toggle/button. |
| Poll failure (stale, alert+Retry visible even collapsed, recovery/later re-expand) | met | `dock-desktop-stale.png`; poller tests; auto-expand helper tests. |
| Revoke failure (danger alert+Retry visible even collapsed; Retry auto-expands while revoking) | met | `dock-desktop-revoke-error.png`; poller tests; auto-expand helper tests. |
| Revoked / expired (dock hidden, composer normal) | met | Poller tests assert `grant null`/hidden; component returns `null`; prototype CDP verified revoked notice/hidden card. |

No `gap` rows remain for the pre-merge tree. Live DSH Desktop rollout capture is a post-release
verification step noted in `reviews/ui/README.md`; rendered evidence here comes from the production
CSS/DOM fixture with real DSH dock variables/tokens.
