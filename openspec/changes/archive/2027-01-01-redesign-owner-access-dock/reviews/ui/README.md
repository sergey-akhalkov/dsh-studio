# Rendered UI evidence — task 2.2

- **Code commit**: `4fa920181989e619226784b46de0d5ae4cb28137` (runtime client bundle SHA-256
  `7525809588C6DAFA209FCD70BA1C0485D62C11782292EF62B3527076A93BFC76`;
  client CSS/DOM unchanged since `94bafe33033a9556d3e72a9d85af48a3fd73eb1b` apart from the
  plain-text fallback separator fix; post-lane `4fa92018` is type-only and yields the identical
  bundle).
- **Harness**: `reviews/ui/dock-fixture.html` — an interactive local fixture using the exact
  production `.dsh-owner-access-*` CSS extracted from `packages/plugin-session-tools/src/client/index.tsx`
  at the code commit and the production DOM class/ARIA structure (`id="owner-access-details"`
  matches `aria-controls`, `data-stale="true"` for any error including revoke error, `role="alert"`,
  disabled toggle/revoke while revoking, chevron rotation via `aria-expanded`). DSH composer dock
  variables (`--dsh-composer-side-clearance`, `--dsh-composer-dock-inset`,
  `--dsh-composer-card-max-width`) and DSH dark/light alias tokens are set on the fixture; mock
  Goal and Timeline rows use the same geometry formulas and elevated surface. Buttons have real
  click handlers: Details/Collapse toggle, Revoke access, Retry (poll and revoke), spawned-session
  link activation, and Escape+focus handling; network faults are simulated in the fixture (poll
  failure, first revoke attempt fails then a Retry succeeds).
- **Live DSH capture completed (owner-approved sequencing)**: after implementation PR #124 merged,
  interim RC `v11.0.0-rc137` was released and rolled out in-process to the desktop profile.
  `reviews/ui/live/README.md` and the cropped frames under `reviews/ui/live/` record the real DSH
  Desktop session: active grant dock aligned with Goal/OpenSpec rows (`live-collapsed.png`),
  expanded inline details with real spawned-session link `New session · 6ccb`
  (`live-expanded.png`), real navigation through `uiWorkspace.openSession`
  (`live-session-link-opened.png`), in-flight revoke (`live-revoking.png`), and confirmed revoked
  dock hidden (`live-revoked.png`). Network-fault error/Retry states were not fault-injected into
  the live Host and remain covered by the interactive production-CSS fixture below and unit tests.
  No credentials, tokens, or unrelated session content appear in tracked frames.
- **Browser**: Microsoft Edge headless via CDP, one throwaway profile under `.tmp`, emulated
  viewport (1440×900 desktop, 390×844 narrow with device-metrics override), `deviceScaleFactor: 1`,
  no browser chrome.

## Scenarios and frames

| Scenario | Frame | Viewport / theme | Observed result |
| --- | --- | --- | --- |
| Initial collapsed active dock | `dock-desktop-collapsed.png` | 1440×900 dark | Full-width centered card matches Goal and Timeline row width/edges; single 36px header with green dot, `Spawn access`, `09:56 · Launches 1/3`, `Details` and chevron; no body or alert. |
| Click Details → expanded | `dock-desktop-expanded.png` | 1440×900 dark | Toggle becomes `Collapse` (aria-expanded true); elevated menu surface; two-column detail grid (`Target`, `Expires in`, `Used`, `Limits`); `Spawned sessions` with local link `Investigate failure` and non-clickable remote `New session · te-3 · Office PC`; descendant note; in-panel `Revoke access`. |
| Simulated poll failure auto-expands | `dock-desktop-stale-expanded.png` | 1440×900 dark | Dock switches to stale warn dot (`data-stale="true"`), panel auto-expands with `Access status is unavailable. Retry` alert above the details; body and revoke remain available. |
| Click Collapse during poll failure | `dock-desktop-stale.png` | 1440×900 dark | Details collapse; inline alert and `Retry` stay visible in the collapsed header card; no overflow. |
| Click Retry after poll failure | `dock-desktop-recovered.png` | 1440×900 dark | Alert clears; compact active header restored (green dot, no alert, body collapsed). |
| Click Revoke access → in flight | `dock-desktop-revoking.png` | 1440×900 dark | Panel auto-expands; toggle disabled with aria-expanded true; `Revoking…` disabled button in footer; alert absent. |
| Simulated revoke failure | `dock-desktop-revoke-error-expanded.png` | 1440×900 dark | After failed first revoke, danger alert `Could not revoke access. Retry` appears; dot is warn (`data-stale="true"`); panel remains expanded. |
| Click Collapse during revoke error | `dock-desktop-revoke-error.png` | 1440×900 dark | Details collapse; danger alert + `Retry` stay visible; last known countdown/usage kept. |
| Click Retry after revoke failure | `dock-desktop-revoking-retry.png` | 1440×900 dark | Retry auto-expands the panel and disables toggle/button while second revoke is in flight (`Revoking…`). |
| Confirmed revoke | `dock-desktop-revoked.png` | 1440×900 dark | After retry succeeds the dock disappears; chat shows the revoked outcome; Goal/Timeline/composer remain. |
| Light theme expanded | `dock-desktop-light-expanded.png` | 1440×900 light | Same geometry with light tokens; text, link, note, danger-outline revoke readable. |
| Narrow initial collapsed | `dock-narrow-collapsed.png` | 390×844 dark | Fits 390px with no horizontal overflow; full-width header row. |
| Narrow click Details → expanded | `dock-narrow-expanded.png` | 390×844 dark | Details grid single column (measured one column; no overflow); spawned-session link and remote entry readable; revoke reachable; header wraps toggle cleanly. |
| Revoked / expired | (component returns `null`) | — | Confirmed revoke frame shows no dock; existing poller tests cover confirmed revoke and local expiry hiding the card. |

## Comparison with the approved prototype

Compared with `design/approved/index.html` (variant C, owner-selected) and the archived capture:

- **Same structure and journey**: full-width composer-dock row like Goal/Timeline; compact header
  with status, title, remaining time, usage, and `Details`/`Collapse` disclosure; inline expanded
  body with target, remaining, used, limits, spawned-session list, descendant note, and revoke
  action; no floating popover or close button.
- **Owner follow-up included**: expanded body lists spawned sessions under `Spawned sessions`;
  local sessions are link-styled buttons (`Investigate failure`), remote child rows show the node
  label (`Office PC`), and untitled sessions use `New session · <last4>`.
- **Product-native realization**: production CSS uses DSH alias tokens and the same composer-dock
  geometry variables as Goal/Timeline/OpenSpec; real markup carries `aria-expanded`,
  `aria-controls` matching the body id, `role="alert"`, disabled states, and focus-visible styles.
  The archived prototype's illustrative chat/sidebar are not product UI required by the change.
- **Intentional differences**: English UI copy shown in the fixture matches the real DSH Client
  locale; Russian labels are exercised by unit tests. Expiry row reuses existing
  `Expires in` / `Истекает через` copy. The prototype's mock popover is removed by design.

## Verification performed

- The CDP capture script drove the interactive fixture with real DOM clicks and asserted every
  transition before capturing: initial collapsed → Details click expands (`aria-expanded=true`,
  body id matches `aria-controls`) → simulated poll failure auto-expands with stale dot + alert →
  Collapse hides body but keeps alert → Retry clears alert to collapsed active → Details expand →
  Revoke click sets revoking, forces expand, disables toggle/revoke → first attempt fails with
  danger alert + stale dot → Collapse hides body but keeps danger alert → Retry auto-expands and
  disables controls → second attempt succeeds and removes dock with revoked notice → light theme
  expand → narrow 390px collapsed/expanded with single-column details and no horizontal overflow.
  All `INTERACTIVE_FIXTURE_OK` assertions passed.
- Temporary CDP/browser processes were stopped after capture; only sanitized PNG frames, the
  fixture, GIF, and this record are tracked.

## GIF pass (task 2.6)

- **Artifact**: `dock-states.gif` — 1280×800, 9 frames, loop forever, 15.7s total, 486,732 bytes,
  SHA-256 `1594d06fc931bbaa9df541b257af1b52d85835c5cf99eb95848589c3e7f4e29e`.
- **Frame sequence (driven by actual fixture clicks)**: initial collapsed active (1600ms) →
  clicked expanded with spawned-session link/remote entry (2200ms) → poll failure auto-expanded
  with stale alert (1800ms) → collapsed while alert remains (1800ms) → revoke in flight with
  disabled controls (1500ms) → revoke failure danger alert expanded (1800ms) → collapsed with
  danger alert + Retry visible (1500ms) → Retry auto-expanded in-flight (1500ms) → confirmed
  revoke hidden dock with revoked notice (2000ms).
- **Inspection**: frames readable at 1280×800; width/edges align with Goal/Timeline rows;
  collapsed header is one compact row; expanded details show two-column grid, local link, remote
  child, note, in-panel revoke; stale/error alerts remain visible while collapsed; revoking state
  is distinct and disabled; Retry recovers to either compact active or confirmed revoked; no
  clipping, overlap, secrets, or unrelated application data. No visible defect remains after the
  fixture fixes.
