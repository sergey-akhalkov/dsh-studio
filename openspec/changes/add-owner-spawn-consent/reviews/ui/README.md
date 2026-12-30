# Rendered UI evidence — task 3.3

- **Code commit**: `950c9a36f443355399803f3e60071d8a95c01d16` (final code tree synced with `origin/main` `4cabd98a2`; rendered frames were captured on DSH `0.4.0-rc.2` with the Client bundle unchanged since `518fb698d8a2be503fa4fc4daffcd80ead720d78`; subsequent changes were formatting-only Host repair and base dependency/version syncs, with no Client source or bundle change).
- **Harness**: isolated `dsh --profile dev --no-open --port 0` on DSH `0.4.0-rc.2` (temporary CLI under the workspace `.tmp`), with a throwaway `DSH_HOME` under the workspace `.tmp/owner-consent-ui`, the built local `@dsh-studio/plugin-session-tools` package, and a temporary evidence-only plugin that calls the real `root_sessions_spawn` tool and real owner-access routes. The live DSH profile and machine home were not touched. The Preview Notice and sign-in overlays were dismissed before capture so frames show only the product surface.
- **Browser**: Microsoft Edge headless (`--headless=new`), unique throwaway profile per capture, CDP screenshots at native viewport size. No credentials, auth token, cookies, live sessions, or machine paths appear in the captured frames.
- **Flow exercised**: one live ordinary session with the real `root_sessions_spawn` tool and real Client bundle (English): pending card → `Reject` (`owner-consent-denied`, no session) → fresh trigger and `Allow access` (grant + real spawned child session, `outcome: accepted`) → chip → details popover → blocked polling (`Retry`) → blocked revoke (`Retry`) → confirmed revoke → fresh trigger and allow → shortened Host TTL expiry → fresh trigger and allow on mobile → fresh trigger and allow on light theme. No mock UI was substituted for the product components.

## Scenarios and frames

| Scenario | Frame | Viewport / theme | Observed result |
| --- | --- | --- | --- |
| Pending approval card | `pending-desktop-dark.png` | 1440×900 dark | Shared approval card with warning strip, question, target/limits/risk text, `Reject` and `Allow access`; no remember option or countdown; while pending the approval card replaces the composer input surface, and the normal composer returns after the decision. |
| Rejected | `rejected-desktop-dark.png` | 1440×900 dark | Card settles after `Reject`; normal composer returns; Host outcome is `owner-consent-denied`; no new session or grant. |
| Fresh prompt after rejection | `pending-again-desktop-dark.png` | 1440×900 dark | A later trigger prompts again instead of reusing the prior decision. |
| Allowed chip | `allowed-desktop-dark.png` | 1440×900 dark | Chip near composer shows `Spawn access`, countdown from Host remaining time, and `Launches 1/3`; real spawn outcome `accepted` with a spawned session id. |
| Details popover | `details-desktop-dark.png` | 1440×900 dark | Chip opens a dialog anchored above the composer with target (`Evidence Workspace · This PC`), expiry countdown, limits, descendant note, `Close`, and `Revoke access`. |
| Polling failure | `poll-error-desktop-dark.png` | 1440×900 dark | After blocking `owner-access` GET, the last chip stays visible with stale indicator, `Access status is unavailable.` and `Retry`; unblocking recovers. |
| Revoke failure | `revoke-error-desktop-dark.png` | 1440×900 dark | After blocking revoke, the chip and popover remain with `Could not revoke access.` and `Retry`; no false revocation. `Retry` then completes revocation. |
| Revoked | `revoked-desktop-dark.png` | 1440×900 dark | Chip and popover disappear only after confirmed revocation; composer returns. |
| Allowed before expiry | `allowed-before-expiry-desktop-dark.png` | 1440×900 dark | Fresh grant after revocation opens only the compact chip (popover stays closed); `Launches 1/3`. |
| Expired | `expired-desktop-dark.png` | 1440×900 dark | After Host TTL is shortened, the Client hides the chip once local countdown reaches zero; a later trigger prompts again. |
| Mobile pending | `pending-mobile-390.png` | 390×844 dark | Card fits the viewport, controls reachable; no horizontal overflow (`scrollWidth = innerWidth = 390`). |
| Mobile chip | `allowed-mobile-390.png` | 390×844 dark | Chip stays near composer, popover closed after new grant; no overflow. |
| Mobile details | `details-mobile-390.png` | 390×844 dark | Details popover fits on-screen (`left=77`, `right=383`, width 306 in 390 viewport); `Close` and `Revoke access` visible; no overflow. |
| Mobile revoked | `revoked-mobile-390.png` | 390×844 dark | Chip hidden after confirmed revocation on mobile. |
| Light theme pending | `pending-desktop-light.png` | 1440×900 light | Shared approval card uses house light tokens with readable contrast and actions. |
| Light theme chip | `allowed-desktop-light.png` | 1440×900 light | Compact active chip with countdown/usage; popover stays closed on a new grant. |
| Light theme details | `details-desktop-light.png` | 1440×900 light | Popover readable on light surfaces; target, expiry, limits, note, revoke action. |
| Light theme revoked | `revoked-desktop-light.png` | 1440×900 light | Chip hidden after revocation; composer returns. |

## Observed defect and repair

The first rendered pass found that the details popover stayed open across the end of a grant: `open` remained true while the chip was hidden after revoke/expiry, so the next grant for the same session opened its popover without a click. Fixed in `518fb698d` by closing the popover whenever the poller reports `state.grant === null`; valid retained states (poll failure, revoke failure, revoke-in-progress, active grant) keep their existing behavior. The final capture above was taken after the fix; assertions in the capture run confirmed the popover is absent immediately after a new Allow on desktop, mobile, and light theme, and the mobile popover rect stays inside 390 px. No other visible defects were found: copy, alignment, spacing, typography, feedback, waits, and recovery all read cleanly in the captured frames.

## Comparison with the approved prototype

Compared with `design/approved/index.html` and its captures (`pending.png`, `allowed.png`, `allowed-popover.png`, `revoked.png`, `mobile-390.png`):

- **Same journey**: spawn-time warning card over the composer with target, limits, risk wording, and Reject/Allow actions → bounded access chip with countdown and usage → details with target/limits/revoke → confirmed revoke/expiry hides access and a later spawn asks again.
- **Product-native realization**: the prototype is an illustrative mock of the conversation; the implementation renders the real shared DSH approval card in the real composer and a house-token dock chip/popover, so it does not reproduce prototype-only chat messages, mock session rows, or prototype header chrome. Copy is the approved English flow (Russian strings are covered by dictionary/unit tests and will follow the active Client locale).
- **Intentional differences**: the real approval card has no prototype-only chip rows inside the card; the real popover is anchored to the composer chip and shows the same target, expiry, limits, descendant note, and revoke action; the chip uses `Spawn access · mm:ss · Launches n/3` for compactness and includes the accessible name and expanded/controls attributes.
- **Frames not reproduced**: none of the required delta scenarios is missing rendered evidence; the prototype's illustrative chat/tool rows are not product UI required by the change.

The temporary isolated host and headless browser processes were stopped after capture; only the sanitized PNG frames and this record are tracked.

## GIF pass (task 3.6)

- **Artifact**: `owner-consent-journey.gif` under this directory.
- **Properties**: 1280×800, 5 frames, loop forever, frame durations 2200 / 1400 / 2200 / 2200 / 1600 ms (9.6 s total), 245,960 bytes, SHA-256 `DB9CA6169A7D3D18DA3E932579E702A2877B082325A399EAD0CFC10B541D339D`.
- **Frame sequence (sanitized real rc2 UI frames)**: `pending-desktop-dark.png` (warning card with target/limits/actions) → `allowed-desktop-dark.png` (compact active chip with countdown and `Launches 1/3`) → `details-desktop-dark.png` (details popover with target, expiry, limits, descendant note, `Close`, `Revoke access`) → `revoke-error-desktop-dark.png` (chip and popover retained with `Could not revoke access.` and `Retry`) → `revoked-desktop-dark.png` (chip/popover gone after retry succeeded).
- **Inspection**: frames are readable at 1280×800; alignment and spacing match the house composer dock; typography and copy are unchanged from the approved first-time journey; the warning, active, error/retry, and revoked feedback states are distinct; waits are long enough to read the card, details, and error; recovery shows the error kept in place rather than falsely claiming revocation; no clipping or overlap; no credentials, auth token, machine paths, live sessions, or unrelated application data appear.
- **Findings**: none requiring repair. The GIF was assembled only from the already inspected final rc2 frames; no code changed after the rendered pass.
