# Lane 2 Review — Client approval card, active access chip, packaging, docs

- **Lane**: tasks 2.1–2.3 in `tasks.md`
- **Final reviewed code commit**: `518fb698d8a2be503fa4fc4daffcd80ead720d78`
- **Lane base**: `559063a7f7ad08c334ca7d8f0f5e1bf421663f4f`
- **Final reviewer**: `lane2-owner-consent-r3` (fresh read-only Codex subagent, non-author)
- **Verdict**: PASS
- **Read-only checks on reviewed commit**:
  - `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-session-tools/test/client/client.test.ts --retry=0` → 11 tests passed.
  - Whole `plugin-session-tools` suite → 105 tests passed; paired-Host owner-consent integration → 1 test passed (106 combined).
  - Working tree clean; no reviewer edits, install, build, or generation.

## Review history and closure

| Round | Commit | Reviewer | Verdict | Findings and closure |
| --- | --- | --- | --- | --- |
| 1 | `b61dcf60d` | `lane2-owner-consent-review` | FINDINGS | Hidden-page polling never paused in production (default `isHidden` always false); background polling erased failed-revoke feedback and changed Retry from POST to GET; slow overlapping polling discarded every slower successful response. Optional notes: chip purpose label, popover Close/Escape/`aria-controls`, README polling wording. |
| 2 | `e64473cea` | `lane2-owner-consent-r2` | PASS | Production defaults read document visibility and subscribe to `visibilitychange`; hidden mounting skips refresh and hidden ticks pause. Independent `pollError`/`revokeError` preserves revoke failure across successful and failed polls and Retry stays POST until retry succeeds or absence/expiry clears it. `inFlight` coalesces outstanding polls so slow responses apply and later polling resumes; disposal/session-switch invalidation preserved. Visible chip purpose label, Close action, Escape handlers, linked `aria-controls`, and regenerated bundle verified. No must-fix findings. |
| 3 | `518fb698d` | `lane2-owner-consent-r3` | PASS | Rendered UI evidence found the details popover stayed open across the end of a grant (`open` persisted while the chip was hidden, so a later grant for the same session showed the popover without a click). Fixed by resetting `open` when the poller reports `state.grant === null`; retained grants on poll error, revoke failure, revoke-in-progress, and active state do not reset. Fresh reviewer confirmed the source/bundle correspondence (`lib/client.js:513` matches `src/client/index.tsx:689`), ran the Client suite (11/11 passed), and found no regressions or remaining must-fix findings. Rendered journey after the fix asserted the popover stays closed on new grants and the mobile popover fits 390 px. |

## Final scope verified

- Manifest `./client` export, published `lib/client.js`, `dsh.client` with `platform: web`, `immediately: true`, conversation/approval/user-questions injects; no install scripts; frozen devDependencies unchanged; no lane lockfile changes.
- Shared approval card selector only for one `root-session-spawn-consent` approval question; shared `conversation.approval.card` warning/title/detail/localized allowLabel; canonical `Allow access`/`Deny` answers through `pending.answer`; no remember/countdown; generic fallback preserved.
- Active access dock polls `/api/plugins/dsh-studio-session-tools/owner-access?sessionId=` with same-origin credentials, Host `remainingMs` countdown, target/expiry/limits/descendant details, close/Escape, revoke POST, failure retention/retry, document-visibility pause, coalesced slow polling, stale-response/session-switch guard, and cleanup.
- English/Russian dictionaries complete; CSS uses existing DSH tokens; accessible button types, dialog/alert roles, labels, focus styles, expanded/controls state.
- Client tests exercise the generated bundle, locale, selector, card model/answers, API paths, visibility default, slow polling, failure/retry, revoke preservation, absence/local expiry, and disposal/session switch.
- README documents consent, fixed limits, wait/cancel, error codes, owner-wide owner-only route selection, durable provenance/legacy limits/recovery, client failure/retry/stale behavior, fallback, and non-inheritance boundaries.

## Post-PASS documentation note

The optional README wording cleanup (removing the older “aborts on unmount/session change” phrasing while keeping the coalesced-polling/late-response description) was applied in `d5d4165b6` with the Host cancellation fix; no Client source, bundle, test, manifest, or behavior changed after `e64473cea`.

## Post-PASS rendered-evidence repair

The final rendered pass after `e64473cea` found only the popover-reset defect described in round 3. It was fixed in `518fb698d` (Client source + rebuilt `lib/client.js`); the generated setup vendor was refreshed in `9053cdb1e`. The fresh non-author Lane 2 re-review at `518fb698d` returned PASS with 11/11 Client tests and no remaining findings. The final frames in `reviews/ui/` were captured after this fix.

Lane 2 is ready for integration. This record is review bookkeeping and changes no reviewed implementation input.
