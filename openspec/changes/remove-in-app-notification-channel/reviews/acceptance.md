# Acceptance evidence: remove-in-app-notification-channel

Automated evidence recorded on 2026-12-14 against code/test revision
`cb9326672c1452c8ddbb866eaf4223ac2a19a112` on branch `lane/remove-notifications` after merging
`main` (including the implementation commits `0ade36f14` and its predecessors). The branch was
fast-forwarded afterwards over the docs-only main merge
`1b1e43912b9497ba174ad014da95f08dc7c91eae`; that merge changed no code, tests, or generated files.
The live harness home, the Desktop profile, and the owner-gated live environment were not read or
modified.

## Narrow checks and branch test run

Environment: Windows NT 10.0.26300.0, Node v24.18.1, pnpm 11.28.5, DSH target `0.2.2-rc.2`.

| Check | Command | Result |
| --- | --- | --- |
| Notification suite | `rtk vitest run packages/plugin-notifications/test` | exit 0, `success=True passed=128 failed=0`; `VITEST_MAX_WORKERS` unset |
| Full test suite | `rtk vitest run` (same as `pnpm exec vitest run`) | exit 1, `success=False suites=1424 passed=7573 failed=7 total=7597`; all 7 failures are outside this change (listed below); notification suite rerun after the full run: exit 0, `passed=128 failed=0` |
| Typecheck | `rtk pnpm typecheck` | exit 0, `TypeScript: No errors found` |
| Generated drift | `rtk pnpm gen:check` | exit 0, `964 generated files match (29 plugin(s))` |
| Repository validation | `rtk pnpm validate:repo` | exit 0, `2289 file(s) scanned, 29 plugin package(s), AGENTS.md 16000 bytes (budget 16000), no problems` |
| Change validation | `pnpm exec openspec validate remove-in-app-notification-channel --strict` | exit 0, `Change 'remove-in-app-notification-channel' is valid` |

The 7 full-suite failures are outside `plugin-notifications` and were not modified by this change:

- `React Flow dependency records the whole built bundle size against the documented budget` —
  `AssertionError: expected 755862 to be less than 754500` (`packages/plugin-workflows/test/canvas-budget.test.ts:101`).
- `retro fresh checkpoint ignores an answer already settled by its own turn checkpoint` — test
  timeout 40000 ms (`packages/plugin-workflows/test/host-wiring.test.ts:1634`).
- `parity report refusal at runtime loads with the shipped report and honors profile maxBlocks 129`
  — test timeout 40000 ms (`packages/plugin-workflows/test/host-wiring.test.ts:2735`).
- `resume start paths starts a reviewer when a matching section PASS misses a portable approval` —
  test timeout 120000 ms (`packages/plugin-workflows/test/review-resume.test.ts:672`).
- `acceptance: worktree cleanup discovers the workspace through a live agent, keeps the lane, then
  removes only it on the retained target` — test timeout 180000 ms
  (`packages/plugin-worktrees/test/acceptance.test.ts:485`).
- `registered pane keeps a clean merged manual row on the confirmation path` — pane did not reach
  the expected state (`packages/plugin-worktrees/test/pane.test.ts:1117`).
- `worktree routes sweeps one repository once for two session directories and reports it` — test
  timeout 40000 ms (`packages/plugin-worktrees/test/routes.test.ts:1213`).

The full `pnpm check` gate was not run in this lane; task 5.1 belongs to lead.

The built, vendored, and throwaway-installed client bundles are byte-identical:

- `packages/plugin-notifications/lib/client.js` SHA-256:
  `A4821621CBECDD503D9F7D0206DCAFCB390C1BDD2027ADA1A697AFE3CAE56B75`.
- `packages/setup/node_modules/@dsh-studio/plugin-notifications/lib/client.js` SHA-256:
  `A4821621CBECDD503D9F7D0206DCAFCB390C1BDD2027ADA1A697AFE3CAE56B75`.
- Throwaway dogfood install's
  `profiles/owner-copy/node_modules/@dsh-studio/setup/node_modules/@dsh-studio/plugin-notifications/lib/client.js`
  SHA-256: `A4821621CBECDD503D9F7D0206DCAFCB390C1BDD2027ADA1A697AFE3CAE56B75`.

Generated output came from `pnpm build` and `pnpm gen`; neither tree was hand-edited.

## Task 2.9 documentation evidence

- The `@dsh-studio/plugin-notifications` row in the root `README.md` names the three channels
  (system notification, sound, title counter), the visible-and-focused conversation viewing rule, a
  native toast while another chat or Settings has focus on Windows Desktop, and title-only
  degradation. It no longer mentions an overlay notice, an in-app notice, Escape, or a card.
- `pnpm exec biome check --write README.md` exited 0 and changed only the table padding of that row;
  the committed diff for `README.md` is that single row.
- A case-insensitive grep of the updated row returned `0` matches for each of `overlay notice`,
  `in-app notice`, `Escape`, and `card`.
- The Session notifications section of `docs/plugins.md` already described the three channels, the
  viewing rule, native toast behavior while another chat or Settings is focused, and title-only
  behavior; it contained none of the obsolete positive wording and needed no edit.

## Regression evidence recorded for implemented tasks

Red runs used the previous revision's source or the documented negative mutation; each was followed
by restoring the committed source and a green run.

- **1.3 hidden-document isolation.** Removing the `visibilityState` check made both new hidden
  question/finish tests fail (`exit 1`, `passed=0 failed=2`, `expected [] to have a length of 1 but
  got +0`); restored, both passed (`exit 0`, `passed=2 failed=0`).
- **2.10 asynchronous OS post failure.** Against the previous `notifier.ts`/`runtime.ts`, the new
  notifier test failed (`exit 1`, `passed=1 failed=1`, `expected 'object' to be 'function'`) and the
  new runtime fallback test failed (`exit 1`, `passed=3 failed=1`, `expected [] to have a length of
  1 but got +0`); restored, the targeted runs passed (`passed=2 failed=0` and `passed=4 failed=0`).
- **2.11 opaque notification tags.** Against the previous `runtime.ts`, the privacy test failed
  (`exit 1`, `passed=1 failed=1`, `expected '{"body":"A question needs your answer…' not to contain
  'session-secret-4f8c'`); restored, the targeted tests passed (`exit 0`, `passed=2 failed=0`).
- **Late fallback sound guards (`207d31835`).** Against the previous `engine.ts`/`runtime.ts`, the
  master-disabled, single-finished-session-viewed, and fully-viewed-summary tests each failed with
  `exit 1`, `passed=3 failed=3`, `expected [ [] ] to have a length of +0 but got 1`; restored, the
  full notification suite passed (`exit 0`, `passed=124 failed=0`). Removing the `played` guard and
  advancing the long-turn test by 5000 ms failed (`exit 1`, `passed=0 failed=1`, `expected [ [], []
  ] to have a length of 1 but got 2`).
- **Spec-review follow-up (`0ade36f14`).** Against the previous `engine.ts`/`runtime.ts`, the
  modified activation test and the hidden-finish activation test failed (`expected 'Session —
  DeepSeek Product' to be '(1) Session — DeepSeek Product'`), the stale-generation test failed
  (`expected [ [] ] to have a length of +0 but got 1`), and the status-read failure test failed
  (`expected true to be false`); combined run `exit 1`, `passed=1 failed=4` (the new hidden-question
  activation test passes on both revisions and documents that path). Restored, the full
  notification suite passed (`exit 0`, `passed=128 failed=0`).

## Task 4.1 — dogfood in a fully throwaway environment: COMPLETED

No live harness home or Desktop profile was read, copied, or modified. A synthetic
Desktop-equivalent profile was prepared entirely inside the ignored throwaway tree:

- Throwaway owner home: `.tmp/notif-dogfood-owner/`, profile `desktop-synthetic`, initialized from
  the shipped DSH `0.2.2-rc.2` default `web` template (`@deepseek-ai/dsh-base` and
  `@deepseek-ai/dsh-web-app`, the renderer bundles; `private: true`, empty dependencies,
  `cordis.yml`, `cordis.patch.yml`, `pnpm-workspace.yaml`). A synthetic owner override was added to
  `cordis.patch.yml` (`- id: ui-chat` with `config.transcriptView: standard`) to exercise owner-row
  preservation.
- The machine's installed CLI reported `0.3.0-rc.1`, outside this checkout's `>=0.2.2-rc.2 <0.3.0`
  engine range. `DSH_CLI` therefore pointed to a throwaway shim invoking the pinned
  `@deepseek-ai/dsh@0.2.2-rc.2` package from the pnpm cache; `DSH_HOME` pointed to the throwaway
  owner home, `DSH_PROFILE=desktop-synthetic`, `DSH_KEEP=1`, `DSH_TELEMETRY_DISABLED=1`.
- `pnpm dogfood` on 2026-12-14 exited `0` (throwaway home `.tmp/dogfood-home-khhFPm`, snapshot
  `.tmp/dogfood-snapshot-VpO4GM`). Every check printed `ok`: compose the copied owner profile before
  installation (1.3 s); run `install.ps1` against the profile copy (33.3 s); the installer backed up
  the profile files; the installer enabled the documented bundles and kept the setup bundle last
  (20.4 s); the profile copy patch is byte-identical; the installed setup version matches this
  checkout; the composed copy contains the setup rows and defaults (1.6 s); every owner-patched row
  keeps its effective config; the live profile was not modified. Output ended with
  `dogfood: install.ps1 round-trip passed against a copy of 'desktop-synthetic'` and
  `the live profile and the running Harness were not touched`.
- Synthetic source and snapshot hashes match after the run:
  `package.json` `F94A5A87832A5C25C14F49BEBD852BD0559EF20A19B1EBC4A6990797D0BA641D` and
  `cordis.patch.yml` `2F1A656558D6568BB491BDE3544171B91DFD233466683D31C675BE5225EFF2CE`.
- The throwaway-installed setup's `plugin-notifications/lib/client.js` SHA-256 matches the built and
  vendored copies (see hashes above).

Scope: this proves the `pnpm dogfood` / `install.ps1` round-trip, bundle selection, setup
rows/defaults, owner-row preservation, backup, and packaged client hash for a fresh valid
Desktop-equivalent profile without touching the live profile. It does not certify machine-specific
state of the owner's live Desktop profile and performed no live installation.

## Owner-gated live remainder (not ticked)

### Tasks 4.2–4.3 — owner-visible Windows Desktop delivery: OPEN

No live Desktop session, toast observation, or owner-visible evidence exists yet. Remaining owner
checks on a throwaway `DSH_HOME` with the built pinned client and the selected DSH/Desktop build:

- OS notifications enabled and permission granted; a new question in chat A while chat B is
  focused shows exactly one native Windows toast for A, leaves B selected, and displays no in-app
  panel; a turn finishing in A while Settings is open shows one native toast after grouping and no
  in-app panel.
- Repeat with fresh events while A is visible and focused: neither a new question nor a finished
  turn produces a toast, sound, new title count, or in-app panel.

### Task 4.4 — live acceptance record fields: OPEN

This file holds the automated evidence and the throwaway installed hash, but the owner-gated live
fields are still missing and must be appended when 4.2–4.3 run: exact Windows, Desktop, and DSH
versions, the live-run `git rev-parse HEAD`, the SHA-256 of the installed `lib/client.js` matching
the pinned built `lib/client.js` in the live desktop profile, confirmation that `DSH_HOME` was a
throwaway profile, and the exact observations and time, with no secrets or live profile data.

### Tasks 5.1–5.2 — pinned integration gate: OPEN

Task 5.1 still requires one `pnpm check` at the configured worker pool (`VITEST_MAX_WORKERS` unset)
by lead on the final frozen integration revision with no live review running.

Task 5.2 branch pre-run is recorded above: `pnpm gen:check`, `pnpm validate:repo`, and
`pnpm exec openspec validate remove-in-app-notification-channel --strict` all exited `0` on the
tested revision, and the full `pnpm exec vitest run` exited `1` with only the 7 unrelated
`plugin-workflows`/`plugin-worktrees` failures listed above while the notification suite passed
(128/128). The 5.2 checkbox remains open until lead reruns the commands on the same frozen
integration revision as 5.1 and confirms all three validators and the full test suite are green.

## Review, sync, and archive remainder

No review wave, spec sync, or archive was started from this lane. Lead still owns the central
`workflows` task/spec/integration review wave, the `docs/openspec-status.md` entry on the frozen
revision, owner archive authorization, delta sync and archive, and `pnpm reviews:check --change
remove-in-app-notification-channel` / `--all`. No push, version bump, tag, or release was done.
