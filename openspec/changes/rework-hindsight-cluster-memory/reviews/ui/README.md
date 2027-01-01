# Final rendered UI evidence

- **Change**: `rework-hindsight-cluster-memory`
- **Tree**: branch `hindsight-credential-reuse`, final reviewed tree after `2c63e805b` (client
  code identical to the accepted tree at `5089e6e47`; owner-approved presentation deviations
  recorded in `design.md` and spec review round 14)
- **Client under test**: the reviewed `HindsightSettingsView` from
  `packages/plugin-hindsight/src/client/settings.tsx`, with its real CSS, React JSX, store types,
  settings model and `EN` locale dictionary.
- **Harness**: deterministic browser harness under `.tmp/ui-harness/` built from that reviewed
  source with the repository's installed `esbuild`, using the DSH client's bundled React/ReactDOM
  modules and Microsoft Edge headless (`msedge.exe`). All inputs are synthetic demo data; no live
  DSH profile, cluster, owner credentials, or real remote was used. The neutral capture panel around
  the component only frames the section; DSH owns the real Settings shell, and the prototype's demo
  bar/faded app background are scaffolding by design (`design.md` line 83).
- **Viewports/theme**: `1440×1000` desktop and `390×844` narrow, light theme with DSH token names
  populated from the approved palette (`#3d6df2` primary fill, `#101828` labels, `#f2f4f7` canvas).
  Narrow captures constrain the harness shell to 390 px because Windows Edge headless enforces a
  wider minimum layout window; the component's `@media (max-width: 720px)` rules are active and the
  exported image is 390×844.
- **Sanitization**: all repository URLs, versions, owner handles and states are synthetic; no
  credential value is present in any capture. The invalid URL capture uses the explicit synthetic
  text `synthetic-password`/`synthetic-query` to exercise the credential-bearing URL rejection
  message. The masked credential capture has an empty input value.

## Captures

Every file below is from the reviewed client at the commit above.

| File | Viewport | Scenario |
| --- | --- | --- |
| `desktop-light-ready.png` | 1440×1000 | Ready: writer, backup age, mirror, backup action, reconfiguration, full-backup contents and failover note |
| `narrow-light-ready.png` | 390×844 | Ready at narrow width, no horizontal clipping |
| `desktop-light-first-run.png` | 1440×1000 | First run / Not set up with setup and credentials actions |
| `desktop-light-wizard-step1.png` | 1440×1000 | Wizard step 1 — Repository, first-run branch default `main` |
| `narrow-light-wizard-step1.png` | 390×844 | Wizard step 1 at narrow width, `main` default, full-width controls |
| `desktop-light-wizard-step1-invalid.png` | 1440×1000 | Invalid `http://` repository and invalid branch; inline errors and entered values retained |
| `desktop-light-wizard-step1-credentials-url.png` | 1440×1000 | Synthetic credential/query-bearing URL rejected inline with entered value retained |
| `desktop-light-wizard-step2-missing.png` | 1440×1000 | Step 2 — Credentials with Git missing; Continue disabled |
| `desktop-light-wizard-step2-configured.png` | 1440×1000 | Step 2 — both credentials configured |
| `desktop-light-wizard-step3.png` | 1440×1000 | Step 3 — Initialize summary |
| `desktop-light-reconfigure-step1.png` | 1440×1000 | Reconfigure (`edit` mode) prefilled with a modified draft branch |
| `desktop-light-credentials-missing.png` | 1440×1000 | Credential dialog with both rows missing and cluster owner-approval guidance |
| `desktop-light-credentials-configured.png` | 1440×1000 | Credential dialog with both rows Configured and Replace actions |
| `desktop-light-credentials-edit-masked.png` | 1440×1000 | Masked write-only credential entry with empty-value inline error |
| `desktop-light-owner-waiting.png` | 1440×1000 | Owner confirmation waiting for Initialize memory with exact summary, production memory-unchanged note, expiry note, verification link and cancel action |
| `desktop-light-owner-applying.png` | 1440×1000 | Owner-approved/applying state with Approved badge, Starting memory status, first-start multi-minute note, hidden expiry note/verification link and disabled Cancel |
| `desktop-light-owner-credential-waiting.png` | 1440×1000 | Credential write owner confirmation waiting with credential kind/mode summary, credential submission note and no value |
| `desktop-light-owner-expired.png` | 1440×1000 | Owner confirmation expired with production summary note, Try again and Close |
| `desktop-light-owner-denied.png` | 1440×1000 | Owner denied with no-mutation message |
| `desktop-light-owner-cancelled.png` | 1440×1000 | Owner confirmation cancelled with no-mutation message |
| `desktop-light-owner-browser-unavailable.png` | 1440×1000 | System-browser handoff failure with actionable retry/close |
| `desktop-light-busy-initializing.png` | 1440×1000 | Busy initializing state with disabled controls and Working indicator |
| `desktop-light-success-ready.png` | 1440×1000 | Success announcement after initialization with Ready status |
| `desktop-light-save-failure.png` | 1440×1000 | Reconfigure save failure: single error announcement and retained draft |
| `desktop-light-credential-save-failure.png` | 1440×1000 | Credential store failure guidance in the open dialog |
| `desktop-light-outage.png` | 1440×1000 | Remote outage / Backup delayed with Check remote now and Back up locally now |
| `desktop-light-outage-busy.png` | 1440×1000 | Outage with remote check in progress and duplicate actions disabled |
| `desktop-light-restore-blocked.png` | 1440×1000 | Restore blocked with Retry restore and Review settings |
| `desktop-light-restore-blocked-busy.png` | 1440×1000 | Restore retry in progress with duplicate actions disabled |
| `desktop-light-standalone.png` | 1440×1000 | Standalone local memory ready without a backup remote |
| `desktop-light-non-owner-readonly.png` | 1440×1000 | Non-owner read-only Ready page with disabled mutations and reason |
| `desktop-light-loading.png` | 1440×1000 | Explicit status-checking state before Ready |
| `desktop-light-unavailable.png` | 1440×1000 | Unavailable status with error message and Retry |
| `hindsight-settings-journey.gif` | 960×695 frames | Sanitized 12-frame guided journey: Ready → First run → step 1 (`main` default) → invalid input → step 2 missing/configured → summary → owner waiting → Approved/applying → success → reconfigure → save failure |

## Comparison with `design/approved/`

- Compared against variant C reference captures in `design/approved/shots/` and the approved
  states/flows in `design/approved/README.md`: status-first Ready/First run, three-step wizard,
  strict validation with retained values, missing/configured/write-only credentials, owner
  confirmation waiting/expired/deny/cancel, busy/success, outage/restore recovery, draft/Back/Cancel
  semantics, standalone, read-only and 390 px narrow layout are all represented by rendered captures
  above.
- The approved demo bar and faded application background are intentionally not part of the shipped
  section (`design.md` line 83); the harness frames the actual section in a neutral DSH-token panel
  and does not fabricate the DSH Settings navigation shell.
- **Owner-approved presentation deviations (2027-01-02)**: the owner explicitly reviewed and
  approved keeping the shipped UI differences from variant C: neutral Ready card border and
  secondary “Back up now” button instead of the prototype's tinted card/blue primary; compact
  status section with the `Runtime`/`Health` metadata line and no prototype sidebar; heading
  “Hindsight memory settings” without the prototype subtitle; compact first-run copy; and compact
  owner-confirmation summary/context with the production contextual note rather than a separate
  operation title. The approval is recorded in `design.md` and covered by spec review round 14
  PASS. Final captures and the GIF above were refreshed from the reviewed tree.
- **Visible defects found and repaired during this capture pass**:
  1. Cluster credential dialog previously said “Standalone local settings do not require owner
     approval.” on a cluster page. It now states cluster owner approval is required, keeps the
     standalone wording on standalone pages, and has an EN/RU string plus a UI test.
  2. Reconfigure save failure previously rendered the same error twice (global notice and inline
     wizard alert). The view now renders the matching error once and has a UI test.
  3. The first narrow harness run clipped content because Edge's minimum headless layout width was
     larger than the requested window; constraining the harness shell to 390 px confirmed the
     component's narrow layout itself has no horizontal clipping.
- **Boundary**: the external system-browser WebAuthn approval page belongs to DSH's owner
  verification service, not this client; captures show the waiting, Approved/applying,
  verification-page link and browser-unavailable states, not a simulated approval page. Live owner
  ceremony and runtime behavior passed the real Windows acceptance at `5089e6e47` (30/30 checks).
