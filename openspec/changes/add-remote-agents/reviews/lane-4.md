# Lane 4 Review — Remote-agents Client (in progress, BLOCKERS)

- Change: `add-remote-agents`
- Worktree: repository worktree `add-remote-agents`
- Branch: `add-remote-agents`
- Reviewed commits: `67f3ca63d`, `503fdc3c7`, `cd5e467f2`, `77a67f20d`, `29ba34cae`; latest repair `9a5ceeb68`
- Reviewers: fresh independent read-only Codex reviewers (`lane4-reviewer`, `lane4-rereviewer`, `lane4-final-reviewer`, `lane4-verify-reviewer`, `lane4-pagination-verify`; the lane author is `lead`). Each round used a fresh reviewer because the Codex backend cannot accept follow-up messages.
- Scope: group 4 tasks 4.1–4.10 in `packages/plugin-remote-agents/src/client/**`, `test/client/**`, generated Client bundle and the loopback owner page.

## Verdict

**BLOCKERS — task 4.10 remains open.**

The independent reviews verified the implemented Client surfaces and found real defects in checked tasks; those defects were repaired and re-reviewed over several rounds. The two known task blockers remain open:

1. **4.3 — full local Workspaces parity** is incomplete: drag-and-drop, context menus, session rename and keyboard/focus tree navigation are not implemented in the plugin override. Directory picking, local actions, collapsed rail and offline local fallback exist, but full parity has not been demonstrated on installed DSH. The override remains off by default behind the experimental flag.
2. **4.8 — real authenticator acceptance** is not met. Available evidence is a single configured PC in isolated DSH Web with a virtual WebAuthn authenticator. Real Windows Hello/platform-authenticator enrollment, bind/replace and remote approval, a hardware security key, DSH Desktop, and a live two-PC flow remain unverified. The virtual authenticator smoke does not replace this acceptance gate.

## Defects found and repaired

- Remote relations were resolved only against local node rows; `/relations` now accepts node/profile/instance, Client forwards the full target address, and tests cover two nodes sharing a session id.
- Main panel received only `layout`; it now receives `uiWorkspace`, so navigating from a remote relation row to a local lead opens the real local session. The registration test invokes the registered panel component.
- State/draft/command keys and React keys ignored cluster/profile/instance; full remote address keys and strict target comparison are now used, with collision tests.
- Owner verification banner stayed blocked after failure/timeout; `verification` is cleared on failure while the decision request id stays deterministic.
- Catalog errors left peers looking online and hid errors; peers now become stale/unreachable with checking state and errors shown; local fallback from the native snapshot renders workspaces instead of returning null.
- Offline/retry state was not persisted per address and cached capabilities enabled stale actions; offline state is keyed by full address, composer/Stop/decisions wait for a fresh initialized result, and offline Subagents/relation rows show `Last known`.
- Activity sources stayed registered on disable and retained rows after Host errors; registration is tied to configured activation and stale rows clear on Host error/disable. Activity identity/signature include full address and navigation metadata so a changed instance/profile updates `onClick`.
- Return navigation/focus and relation row time were missing; remote return stack, panel focus, relation `updatedAt`, owner-page `lang`/waiting translation and theme-token colors for selection/badges/banners/buttons/success notices were added.
- Browser opener ignored blocked popups; a shared opener checks `window.open` failures and detaches the opener.
- Polling could starve when responses exceeded the 2600 ms interval; `createRefreshGate` serializes refreshes and skips ticks while one is in flight.
- History older than the 200-event page was inaccessible; Host `openSession` supports `beforeSeq` pages with `hasOlder`/`truncated`, Client prepends pages with scroll preservation, and `hasOlder` survives delta polling and reset. Stale older-page responses and their `finally` loading-state updates are guarded by request/lifecycle/baseline checks.

## Verification evidence

- Independent read-only rounds ran focused Client tests and Host API/read-model tests; the final repair round ran `test/client` + `test/host/read-model.test.ts` (59 tests, 12 files PASS) and `test/host/api.test.ts` (16 tests PASS) on `77a67f20d`.
- Lead verification after repairs: remote-agents package **193 tests passed** before the final `finally` fix; focused state/interaction tests pass after `9a5ceeb68`; `tsc`, Biome, build, `generate --check` and `validate-repo` pass. Isolated DSH Web smoke passed after the round-2 Client repairs (virtual WebAuthn, flagged Workspaces override, local session open, native fallback, no console errors).
- The final `finally` loading-state fix in `9a5ceeb68` is covered by a unit test and type/build checks, but was not independently re-reviewed in a further round.
- Fail-on-revert, mounted React/DOM interaction tests, real keyboard/accessibility acceptance and visual checks in both DSH themes remain unverified. Browser component flows are not covered by the helper tests.
- No DSH source changes, local proxy sessions, writes of remote ids to the local session store/Subagents catalog, or owner private keys in Harness home/Host were found in the reviewed code.

## Task results

- 4.1, 4.2, 4.4, 4.5, 4.6, 4.7, 4.9: implementation and targeted tests exist; defects found in review were repaired. Full acceptance for 4.2/4.9 still depends on component/accessibility/real-device checks noted above.
- 4.3: **BLOCKER** — full local Workspaces parity remains open.
- 4.8: **BLOCKER** — real Desktop/Web/authenticator/two-PC acceptance remains open.
- 4.10: **BLOCKERS** — cannot record PASS until 4.3 and 4.8 close and the combined Client tree passes a fresh independent lane review.
