# Lane 4 Review — Remote-agents Client (in progress, BLOCKERS)

- Change: `add-remote-agents`
- Worktree: repository worktree `add-remote-agents`
- Branch: `add-remote-agents`
- Reviewed commits: `67f3ca63d`, `503fdc3c7`, `cd5e467f2`, `77a67f20d`, `29ba34cae`, `9a5ceeb68`, `13a62104c`, `7e2909d3d`, `72ade292d`; repairs in `8a2dc9f16`; section reorder added after the last round
- Reviewers: fresh independent read-only Codex reviewers (`lane4-reviewer`, `lane4-rereviewer`, `lane4-final-reviewer`, `lane4-verify-reviewer`, `lane4-pagination-verify`, `lane4-post43-reviewer`, `lane4-final-r2`, `lane4-final-r3`, `lane4-final-r4`; the lane author is `lead`). Each round used a fresh reviewer because the Codex backend cannot accept follow-up messages.
- Scope: group 4 tasks 4.1–4.10 in `packages/plugin-remote-agents/src/client/**`, `test/client/**`, generated Client bundle and the loopback owner page.

## Verdict

**BLOCKERS — task 4.10 remains open.**

The independent reviews verified the implemented Client surfaces and found real defects in checked tasks; those defects were repaired and re-reviewed over several rounds. Task 4.3 was implemented and ticked at `13a62104c`. The latest independent review (`lane4-final-r4` at `8f9dd95be`, code `8a2dc9f16`) confirmed the three repairs from the previous round, ran the Client suite (57/57 PASS), and found no new defects; the additional-member configure payload and locale entries were also checked. After that round the lead added persisted user reordering of the remote panel's relation section (`sections.ts`, tests in `test/client/sections.test.ts`), which has not been independently re-reviewed. The known task blocker remains open:

1. **4.8 — real authenticator acceptance** is not met. Available evidence is a single configured PC in isolated DSH Web with a virtual WebAuthn authenticator. Real Windows Hello/platform-authenticator enrollment, bind/replace and remote approval, a hardware security key, DSH Desktop, and a live two-PC flow remain unverified. The virtual authenticator smoke does not replace this acceptance gate.
2. **4.10 — remaining conformance gaps and the section-reorder addition** still require closure/fresh review; full lane PASS requires 4.8 evidence plus mounted remote-view/browser integration, drag/drop live gesture, revoked-before-sync timeline and browser/visual evidence for section reorder as listed in `reviews/conformance.md`.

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
- Local Workspaces parity was restored through public DSH services: workspace rename, session rename through `sessions.using(...).binding.session.rename`, context menus, inline rename with focus/selection restoration, tree keyboard navigation (arrows, Home/End, F2, Shift+F10/ContextMenu), and drag/drop mapping through `workspaces.insertBefore`/`insertSessionBefore`; live Chromium CDP smoke and screenshots recorded in `reviews/client-interaction-smoke.md`.
- Post-4.3 reviews found and the lead repaired: session dragstart bubbling into the workspace drag source; missing workspace F2/context-menu keys; menu trigger focus not restored on close/rename cancel; status pill class interpolation; session rename focus lost when the triggering button is replaced; a late accepted send clearing a newer draft; workspace row action buttons invisible; draft edits/clearing not visible to a remounted same-address view (`DraftStore` subscription); relation/activity local session opens not updating `localSelection`; Stop rendered when `capabilities.stop` was not true.
- Additional-member setup: the unconfigured Settings surface now offers `Configure as an additional member`, sending a `configure` action without `bootstrapOwner` so a second PC can join a pre-seeded cluster without a second owner genesis. This addresses conformance gap G5's UI path; real two-PC replication/role/owner-trust evidence is still required by 4.8.
- Remote panel section reorder: the side panel is a flex column; the relation section has localized up/down controls, skips hidden sections when moving, persists its order in localStorage and normalizes stored order. `moveSectionAmong`/`visibleSectionIds`/`normalizeSectionOrder` are covered by `test/client/sections.test.ts`; native activity order stays delegated to DSH with defaults 210/211.
- First section-reorder review (`lane4-reorder-reviewer` at `d9e3ad73d`) found that CSS `order` changed only visual placement and left DOM/Tab/screen-reader order unchanged. An intermediate four-slot DOM repair was then reviewed by `lane4-reorder-verify` at `336399abb`, which found two P2 defects: fixed slots diverged from the stored order after a hidden Waiting section appeared, and the unkeyed relation section remounted and lost move-button focus. Final repair: all visible sections are rendered by `visibleSections.map` with stable keys (`Fragment key={id}`), so DOM order follows the stored order for every visibility change; move buttons use refs and restore focus to the enabled move button after each reorder. Client suite 60/60 PASS, `tsc`/Biome/build/generate/validators pass. This final repair has not yet had a fresh independent round; mounted Tab/focus and visual evidence remain under G2.

## Verification evidence

- Independent read-only rounds ran focused Client tests and Host API/read-model tests; the final repair round ran `test/client` + `test/host/read-model.test.ts` (59 tests, 12 files PASS) and `test/host/api.test.ts` (16 tests PASS) on `77a67f20d`.
- Lead verification after section reorder: Client suite **60/60 tests, 13/13 files PASS**; `tsc`, Biome, build, `generate`, `validate-repo` and `openspec validate --strict` pass. Remote-agents package full suite was last recorded at 193 tests before the local-parity commits; CI-style full gate is not rerun on this intermediate tree.
- Live Chromium CDP smoke at `13a62104c` observed Workspaces override mount, ArrowDown tree focus, workspace/session context menus, focused inline rename with Host persistence, local session open, and native fallback after disable with no console errors. Drag/drop was skipped live (single-row profile) and is covered only by helper tests.
- Fail-on-revert, mounted React/DOM interaction tests, real keyboard/accessibility acceptance and visual checks in both DSH themes remain unverified. Browser component flows are not covered by the helper tests. `lane4-final-r3` reproduced the late-accepted duplicate-send defect in memory against the built Client; the repair is covered by `interaction.test.ts` store subscription tests.
- No DSH source changes, local proxy sessions, writes of remote ids to the local session store/Subagents catalog, or owner private keys in Harness home/Host were found in the reviewed code.

## Task results

- 4.1, 4.2, 4.4, 4.5, 4.6, 4.7, 4.9: implementation and targeted tests exist; defects found in review were repaired. Full acceptance for 4.2/4.9 still depends on component/accessibility/real-device checks noted above.
- 4.3: **ticked** at `13a62104c` — local rename, context menus, keyboard/focus and drag/drop mapping implemented through public services; live smoke in `reviews/client-interaction-smoke.md`. Remaining parity limits: native extras (fork/copy ID/content search/read state) are not reimplemented, real two-session drag/drop not exercised live, and full native-action parity in installed DSH is not proven. Flag remains off by default.
- 4.8: **BLOCKER** — real Desktop/Web/authenticator/two-PC acceptance remains open.
- 4.10: **BLOCKERS** — cannot record PASS until 4.8 evidence exists, the `8a2dc9f16` repairs pass a fresh independent lane review, and remaining conformance gaps are closed or explicitly accepted by the owner.
