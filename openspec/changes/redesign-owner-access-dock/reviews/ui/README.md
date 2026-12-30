# Rendered UI evidence — task 2.2

- **Code commit**: `507642662f552290a5ff255887fefaf0f2874f56` (client CSS/DOM and host projection
  unchanged since `94bafe33033a9556d3e72a9d85af48a3fd73eb1b` apart from the plain-text fallback
  separator fix).
- **Harness**: local `reviews/ui/dock-fixture.html` using the exact production `.dsh-owner-access-*`
  CSS extracted from `packages/plugin-session-tools/src/client/index.tsx` at the code commit, the
  production DOM class/ARIA structure, DSH composer dock variables
  (`--dsh-composer-side-clearance`, `--dsh-composer-dock-inset`, `--dsh-composer-card-max-width`)
  and DSH dark/light alias tokens; mock Goal and Timeline dock rows and a mock composer use the
  same geometry formulas and elevated menu surface from the shipped Goal/Timeline CSS. The live
  DSH Desktop profile was **not** modified or rolled out in this pre-release tree; live rollout
  verification is performed after the release rollout (`plugin_manager` / `pnpm dogfood`) and is
  not part of this pre-merge capture. No live sessions, credentials, tokens, or machine paths appear
  in the frames; demonstration session data is synthetic.
- **Browser**: Microsoft Edge headless via CDP, one throwaway profile under `.tmp`, emulated
  viewport outside the composer frame (1440×900 desktop, 390×844 narrow with real device metrics
  override), `deviceScaleFactor: 1`, no browser chrome.

## Scenarios and frames

| Scenario | Frame | Viewport / theme | Observed result |
| --- | --- | --- | --- |
| Collapsed active dock | `dock-desktop-collapsed.png` | 1440×900 dark | Full-width centered card matches the Goal and Timeline rows above it (same width and left/right edges); 36px single header row with status dot, `Spawn access`, countdown/usage meta, `Details` toggle and chevron; no body or alert. |
| Expanded active dock | `dock-desktop-expanded.png` | 1440×900 dark | `Collapse` toggle rotated; elevated menu surface; two-column detail grid (`Target`, `Expires in`, `Used`, `Limits`); `Spawned sessions` block with a local link (`Investigate failure`) and a non-clickable remote entry (`New session · te-3 · Office PC`); descendant note; right-aligned `Revoke access` inside the card; no floating layer. |
| Polling failure, collapsed | `dock-desktop-stale.png` | 1440×900 dark | Stale dot (warn), normal `Details` toggle, inline `Access status is unavailable. Retry` alert visible below the header while the details body is collapsed; card stays within the dock column. |
| Revoke failure, collapsed | `dock-desktop-revoke-error.png` | 1440×900 dark | Danger-colored inline `Could not revoke access. Retry` alert remains visible in the collapsed card; last-known countdown/usage kept. |
| Revoking | `dock-desktop-revoking.png` | 1440×900 dark | Panel forced open, toggle disabled, `Revoking…` disabled button in the footer; no floating close button. |
| Light theme expanded | `dock-desktop-light-expanded.png` | 1440×900 light | Same geometry with light tokens; text, link, note, and danger-outline revoke readable on the light elevated surface. |
| Narrow expanded | `dock-narrow-expanded.png` | 390×844 dark | Card fits within 390px with no horizontal overflow; details grid collapses to one column; spawned-session link and remote entry remain readable; revoke reachable; header wraps its toggle cleanly. |
| Narrow collapsed | `dock-narrow-collapsed.png` | 390×844 dark | Single full-width header row fits the narrow composer column without overflow. |
| Revoked / expired | `dock-desktop-revoked.png` | 1440×900 dark | After confirmed revocation the dock is absent; Goal/Timeline rows and composer remain; the same hidden state is returned for expiry (`grant === null`) and covered by poller tests. |

## Comparison with the approved prototype

Compared with `design/approved/index.html` (variant C, owner-selected) and the archived capture:

- **Same structure and journey**: full-width composer-dock row like Goal/Timeline; compact header
  with status, title, remaining time, usage, and `Details`/`Collapse` disclosure; inline expanded
  body with target, remaining, used, limits, spawned-session list, descendant note, and revoke
  action; no floating popover or close button.
- **Owner follow-up included**: the expanded body lists spawned sessions under
  `Spawned sessions`; local sessions are link-styled buttons (`Investigate failure`), remote child
  rows show the node label (`Office PC`), and untitled sessions use `New session · <last4>`.
- **Product-native realization**: production CSS uses DSH alias tokens and the same composer-dock
  geometry variables as Goal/Timeline/OpenSpec; real markup carries `aria-expanded`,
  `aria-controls`, `role="alert"`, disabled states, and focus-visible styles. The archived
  prototype's illustrative chat/sidebar are not product UI required by the change.
- **Intentional differences**: English UI copy shown in the fixture matches the real DSH Client
  locale; Russian labels are exercised by unit tests. The real labels for the expiry row reuse the
  existing `Expires in` / `Истекает через` copy. The prototype's explicit mock popover is removed
  by design.

## Residual verification

- Live DSH Desktop capture and real navigation through `uiWorkspace.openSession` are performed
  during post-release rollout verification; this pre-merge tree provides production-CSS rendered
  evidence and unit/integration coverage for those mechanisms.
- Headless CDP checks on the approved prototype verified the interaction transitions
  (collapse/expand, spawned-session activation, auto-expand on new failure, alert retention while
  collapsed, revoke in-flight/error/retry, Escape+focus, narrow single-column grid without
  horizontal overflow); implementation unit tests cover the same helper contracts.
  Temporary CDP/browser processes were stopped after capture; only sanitized PNG frames, the
  fixture, and this record are tracked.

## GIF pass (task 2.6)

- **Artifact**: `dock-states.gif` (1280×800, 6 frames, loop forever).
- **Frames and durations**: collapsed active (`dock-desktop-collapsed.png`, 2000ms) → expanded
  with spawned-session links (`dock-desktop-expanded.png`, 2400ms) → revoking with disabled
  toggle/button (`dock-desktop-revoking.png`, 1600ms) → stale alert visible while collapsed
  (`dock-desktop-stale.png`, 2200ms) → revoke-error danger alert visible while collapsed
  (`dock-desktop-revoke-error.png`, 2200ms) → revoked hidden dock (`dock-desktop-revoked.png`,
  1800ms). Total 12.2s, 298,163 bytes, SHA-256
  `d580199c7f8b429212bd2cf3a3dfdb844ecd0565b13d9778c305356c4da7a8e8`.
- **Inspection**: frames are readable at 1280×800; the dock shares the Goal/Timeline width and
  edge alignment; collapsed height is one compact row; expanded details show target/limits,
  local spawned-session link, remote child with node label, note, and revoke action; stale/error
  alerts remain visible without expanding; revoking state is distinct and disabled; revoked
  frame shows no dock; no clipping, overlap, secrets, or unrelated application data. No visible
  defect found after the lane repair; no code changed for the GIF pass.
