# Acceptance evidence: remove-in-app-notification-channel

Automated lane evidence recorded on 2026-12-14 against revision
`1dab78fd1b6ec541b2176fbb03f9c1f02b2f3d3d` on branch `lane/remove-notifications` after merging
`main`. The recorded code, tests, and generated files were unchanged by the documentation commit
that adds this record. The live harness home, the Desktop profile, and the owner-gated live
environment were not read or modified.

## Narrow checks on the tested revision

Environment: Windows NT 10.0.26300.0, Node v24.18.1, pnpm 11.28.5, DSH target `0.2.2-rc.2`.

| Check | Command | Result |
| --- | --- | --- |
| Notification suite | `rtk vitest run packages/plugin-notifications/test` | exit 0, `success=True passed=124 failed=0`; `VITEST_MAX_WORKERS` unset |
| Formatting | `pnpm exec biome check --write README.md docs/plugins.md packages/plugin-notifications/src/client/engine.ts packages/plugin-notifications/src/client/runtime.ts packages/plugin-notifications/src/client/notifier.ts packages/plugin-notifications/test/runtime.test.ts packages/plugin-notifications/test/notifier.test.ts` | exit 0, `Checked 7 files`, `No fixes applied` |
| Typecheck | `rtk pnpm typecheck` | exit 0, `TypeScript: No errors found` |
| Generated drift | `rtk pnpm gen:check` | exit 0, `962 generated files match (29 plugin(s))` |
| Repository validation | `rtk pnpm validate:repo` | exit 0, `2276 file(s) scanned, 29 plugin package(s), AGENTS.md 16000 bytes (budget 16000), no problems` |
| Change validation | `pnpm exec openspec validate remove-in-app-notification-channel --strict` | exit 0, `Change 'remove-in-app-notification-channel' is valid` |

The built and vendored client bundles on this revision are byte-identical:

- `packages/plugin-notifications/lib/client.js` SHA-256:
  `0C334989DE980B98A32C1B97F0C04DEDB69497A37AF58C71A7D21D1C573958CE`.
- `packages/setup/node_modules/@dsh-studio/plugin-notifications/lib/client.js` SHA-256:
  `0C334989DE980B98A32C1B97F0C04DEDB69497A37AF58C71A7D21D1C573958CE`.

Generated output came from `pnpm build` and `pnpm gen`; neither tree was hand-edited. The full
`pnpm check` gate was not run in this lane.

## Task 2.9 documentation evidence

- The `@dsh-studio/plugin-notifications` row in the root `README.md` now names the three channels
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

## Regression evidence already recorded for implemented tasks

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

## Owner-gated and live remainder (not ticked)

### Task 4.1 — installer round-trip against a Desktop profile copy: OPEN

Not run in this lane. `pnpm dogfood` defaults to reading the live harness home and its `desktop`
profile, snapshotting them under `.tmp/` and hashing live files; even that read-only access is
outside this lane's allowed scope. No live profile file was read or written.

A throwaway-only route exists in `scripts/dogfood.ts`: `DSH_HOME` and `DSH_PROFILE` select the
profile to copy (defaults are the live home and `desktop`), `DSH_CLI` selects the CLI, and
`DSH_KEEP=1` keeps the throwaway home. Prepare a dedicated throwaway home with a copy of the
Desktop profile as `profiles/<name>`, then run
`DSH_HOME=<throwaway-home> DSH_PROFILE=<name> DSH_CLI=<cli> DSH_KEEP=1 pnpm dogfood`. The script
copies that profile into its own throwaway home as `owner-copy`, runs the committed `install.ps1`
with `-NoStopApp -NoRestart -NoDesktopShortcut -NoHindsight`, and checks bundle selection, setup
defaults/rows, preserved owner config, and the live-file snapshot. This still needs a prepared
Desktop-profile copy (or the owner running the default read-only snapshot) and was not available
here. Remaining: run it on the pinned revision, expect exit 0 and unchanged source files, and record
the result before ticking 4.1.

### Tasks 4.2–4.3 — owner-visible Windows Desktop delivery: OPEN

No live Desktop session, toast observation, or owner-visible evidence exists yet. Remaining owner
checks on a throwaway `DSH_HOME` with the built pinned client:

- OS notifications enabled and permission granted; a new question in chat A while chat B is
  focused shows exactly one native Windows toast for A, leaves B selected, and displays no in-app
  panel; a turn finishing in A while Settings is open shows one native toast after grouping and no
  in-app panel.
- Repeat with fresh events while A is visible and focused: neither a new question nor a finished
  turn produces a toast, sound, new title count, or in-app panel.

### Task 4.4 — live acceptance record fields: OPEN

This file now holds the automated evidence, but the owner-gated live fields are still missing and
must be appended when 4.2–4.3 run: exact Windows, Desktop, and DSH versions, the live-run
`git rev-parse HEAD`, the SHA-256 of the installed `lib/client.js` matching the pinned built
`lib/client.js`, confirmation that `DSH_HOME` was a throwaway profile, and the exact observations
and time, with no secrets or live profile data.

### Tasks 5.1–5.2 — pinned integration gate: OPEN

This lane ran only the narrow checks above. Task 5.1 still requires one `pnpm check` at the
configured worker pool (`VITEST_MAX_WORKERS` unset) on the final frozen integration revision with
no live review running. Task 5.2 requires `pnpm gen:check`, `pnpm validate:repo`, and
`openspec validate remove-in-app-notification-channel --strict` on that same frozen revision; the
narrow runs here are not a substitute for recording that pinned gate.

## Review, sync, and archive remainder

No review wave, spec sync, or archive was started from this lane. Lead still owns the central
`workflows` task/spec/integration review wave, the `docs/openspec-status.md` entry on the frozen
revision, owner archive authorization, delta sync and archive, and `pnpm reviews:check --change
remove-in-app-notification-channel` / `--all`. No push, version bump, tag, or release was done.
