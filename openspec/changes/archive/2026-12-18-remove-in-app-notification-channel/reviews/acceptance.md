# Acceptance evidence: remove-in-app-notification-channel

Automated evidence was first recorded on 2026-12-14 against code/test revision
`cb9326672c1452c8ddbb866eaf4223ac2a19a112` on branch `lane/remove-notifications` after merging
`main` (including the implementation commits `0ade36f14` and its predecessors). It was refreshed on
2026-12-16 on branch `lead/notifications` at
`2e911770b1fc7c62607653f5adcf9293815ce30c` (`main` rc6), which includes the implementation through
`0ade36f14` and the later one-line `engine.ts` fix from `2ce15047a` (`finishedTrace.keys()`); no
notification test files changed between `cb9326672` and `2e911770b`. The live harness home, the
Desktop profile, and the owner-gated live environment were not read or modified.

## Narrow checks and branch test run

Environment: Windows NT 10.0.26300.0, Node v24.18.1, pnpm 11.28.5, DSH target `0.2.2-rc.2`.

| Check (2026-12-16 at `2e911770b`) | Command | Result |
| --- | --- | --- |
| Notification suite | `rtk vitest run packages/plugin-notifications/test` | exit 0, `success=True passed=128 failed=0` (27 suites); `VITEST_MAX_WORKERS` unset |
| Typecheck | `rtk pnpm typecheck` | exit 0, `TypeScript: No errors found` |
| Build | `rtk pnpm build` | exit 0, `29 workspace package(s)`, `10 client bundle(s) written`; `git status --short` empty afterwards (no drift) |
| Generated drift | `rtk pnpm gen:check` | exit 0, `1066 generated files match (29 plugin(s))` |
| Repository validation | `rtk pnpm validate:repo` | exit 0, `2557 file(s) scanned, 29 plugin package(s), AGENTS.md 16000 bytes (budget 16000), no problems` |
| Change validation | `pnpm exec openspec validate remove-in-app-notification-channel --strict` | exit 0, `Change 'remove-in-app-notification-channel' is valid` |

A full test run on 2026-12-14 at `cb9326672` exited 1 (`success=False suites=1424 passed=7573
failed=7 total=7597`); all 7 failures were outside this change and are listed below. The full suite
was not rerun in this lane at `2e911770b`; task 5.1 belongs to lead. The 7 failures recorded then
were:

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

At `2e911770b` the built and vendored client bundles are byte-identical after a fresh
`rtk pnpm build` (no `git diff`):

- `packages/plugin-notifications/lib/client.js` SHA-256:
  `93920A852B819DE4F0F85F1385506CAF31A0DF7DF01D44C9A821A3139D65290F`.
- `packages/setup/node_modules/@dsh-studio/plugin-notifications/lib/client.js` SHA-256:
  `93920A852B819DE4F0F85F1385506CAF31A0DF7DF01D44C9A821A3139D65290F`.

Historical: the 2026-12-14 throwaway dogfood run at `cb9326672` recorded SHA-256
`A4821621CBECDD503D9F7D0206DCAFCB390C1BDD2027ADA1A697AFE3CAE56B75` for the then-built, vendored,
and throwaway-installed copies. The source, version, and built client changed after that run (the
`2ce15047a` `engine.ts` fix and rc3–rc6 version bumps), so that throwaway-installed hash is not the
current pinned hash; a fresh throwaway install was not rerun in this lane. The live Desktop
installed hash remains owner-gated task 4.4.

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

## Task 4.1 — dogfood in a fully throwaway environment: COMPLETED (2026-12-14 at `cb9326672`; not rerun at `2e911770b` in this lane)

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
- The throwaway-installed setup's `plugin-notifications/lib/client.js` SHA-256 matched the then-built
  and vendored copies at `cb9326672` (`A4821621…`, see hashes above).

Scope: this proves the `pnpm dogfood` / `install.ps1` round-trip, bundle selection, setup
rows/defaults, owner-row preservation, backup, and packaged client hash for a fresh valid
Desktop-equivalent profile without touching the live profile. It does not certify machine-specific
state of the owner's live Desktop profile and performed no live installation.

## Final integration gate (2026-12-18)

On branch `finish-notifications-release` based on `main` at
`a48439e6315dfead1a7e75bd89614943f3abb075` (`chore(release): 7.5.0`), the prepared 7.6.0 tree ran
the repository's `pnpm validate` at the configured worker pool (`VITEST_MAX_WORKERS` unset) and
exited `0`. Only version manifests, the lockfile, and the generated setup manifests differ from
`a48439e63` in that prepared tree; the plugin sources and built bundles are unchanged.

- `pnpm typecheck`: exit 0, no diagnostics.
- `pnpm lint`: `Checked 1032 files in 14s. No fixes applied.` (warnings and infos only).
- `pnpm build`: 29 workspace packages, 10 client bundles.
- `pnpm test`: 395 test files passed (395); 8672 tests passed, 17 skipped (8689); 0 failed;
  duration 991.33 s. All eight `packages/plugin-notifications/test` suites passed.
- `pnpm gen:check`: `1068 generated files match (29 plugin(s))`.
- `pnpm validate:repo`: `2569 file(s) scanned, 29 plugin package(s), AGENTS.md 15996 bytes
  (budget 16000), no problems`.
- `pnpm exec openspec validate remove-in-app-notification-channel --strict`: exit 0,
  `Change 'remove-in-app-notification-channel' is valid`, run before archive on the final
  pre-archive tree (artifact digest
  `ca288a708bf80a9394942d6cabc14a21047c9d7bfb45b28beece10e37fde5301`).

An earlier full `pnpm check` attempt on `265f5bef1` at the same worker pool was interrupted by a
Host restart after 93 minutes. In it typecheck, lint, and build passed and seven cases in five
unrelated suites hit multi-minute timeouts under heavy machine load. Rerunning those suites
individually at the same pool with `--retry=0` passed for
`packages/plugin-worktrees/test/git.test.ts`,
`packages/plugin-workflows/test/acceptance.test.ts`,
`packages/plugin-worktrees/test/pane.test.ts`, and
`packages/plugin-workflows/test/host-wiring.test.ts`. In
`packages/plugin-workflows/test/review-host.test.ts` the two performance measurements that had
timed out passed, but two pre-existing lifecycle tests remain timing-flaky (EPERM on a test
rename and duplicate completed signals; filed as issue #74). That file is unrelated to this
change.

## Owner-gated live remainder (not ticked)

### Tasks 4.2–4.3 — owner-visible Windows Desktop delivery: OPEN

No live Desktop session, toast observation, or owner-visible evidence exists yet. This is the
owner-only blocker: both tasks require the owner to run fresh question and finished-turn events in
the Windows Desktop app with OS notifications enabled and permission granted, and to record what is
visible on the owner's desktop (exactly one native Windows toast or none, no in-app card, selection
retained, no sound or new title count while viewed). An agent session may not install into, select,
reload, or restart the live Desktop or dev-host profile, cannot change or grant OS notification
permission, and cannot observe the owner's screen or OS notification centre as owner-visible proof;
the throwaway `pnpm dogfood` round-trip above does not exercise Desktop toast delivery. Remaining
owner checks on a throwaway `DSH_HOME` with the built pinned client and the selected DSH/Desktop
build:

- OS notifications enabled and permission granted; a new question in chat A while chat B is
  focused shows exactly one native Windows toast for A, leaves B selected, and displays no in-app
  panel; a turn finishing in A while Settings is open shows one native toast after grouping and no
  in-app panel.
- Repeat with fresh events while A is visible and focused: neither a new question nor a finished
  turn produces a toast, sound, new title count, or in-app panel.

### Task 4.4 — live acceptance record fields: OPEN

This file holds the automated evidence at `2e911770b` and the historical throwaway installed hash,
but the owner-gated live fields are still missing and must be appended when 4.2–4.3 run: exact
Windows, Desktop, and DSH versions, the live-run `git rev-parse HEAD`, the SHA-256 of the installed
`lib/client.js` matching the pinned built `lib/client.js` (currently
`93920A852B819DE4F0F85F1385506CAF31A0DF7DF01D44C9A821A3139D65290F`), confirmation that `DSH_HOME`
was a throwaway profile, and the exact observations and time, with no secrets or live profile data.
This cannot be completed without the owner-visible run: the lane boundary forbids reading or
modifying the live Desktop profile and forbids installing into or reloading it.

### Tasks 5.1–5.2 — pinned integration gate

Task 5.1 was completed on 2026-12-18 by the final `pnpm validate` gate above: it ran `pnpm check`
(typecheck, lint, build, all 395 test files) plus `gen:check` and `validate:repo` with
`VITEST_MAX_WORKERS` unset and no live review running, all exit 0.

Task 5.2 was verified and ticked on the branch revision `2e911770b` on 2026-12-16:
`pnpm gen:check`, `pnpm validate:repo`, and
`pnpm exec openspec validate remove-in-app-notification-channel --strict` all exited `0` (results in
the table above). All three were re-verified on the final integration tree on 2026-12-18:
`gen:check` and `validate:repo` in the release gate above, and strict OpenSpec validation before
archive on artifact digest `ca288a708bf80a9394942d6cabc14a21047c9d7bfb45b28beece10e37fde5301`
with exit 0.

## Review, sync, and archive remainder

No review wave, spec sync, or archive was started from this lane. Lead still owns the central
`workflows` task/spec/integration review wave, the `docs/openspec-status.md` entry on the frozen
revision, owner archive authorization, delta sync and archive, and `pnpm reviews:check --change
remove-in-app-notification-channel` / `--all`. No push, version bump, tag, or release was done.
