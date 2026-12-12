Paths beginning with `src/` or `test/` are relative to `packages/plugin-notifications/`. Run commands from the repository root.

## 1. Verify which conversation the owner is viewing

- [ ] 1.1 Compare the displayed Desktop view with the inputs read by `src/client/runtime.ts` at startup and delivery. For an event in chat A, record document focus and visibility, the session identified by `sessions.list`, and the active panel when A is open, B is open, and Settings covers A. Verify whether `sessions`, `uiSession`, and `layout` are available when the runtime captures them.
- [ ] 1.2 Correct any demonstrated mismatch in the runtime reads or subscriptions. In `test/runtime.test.ts`, drive the observed service snapshots through `createRuntime`. Verify that a new question and a finished turn produce no signal or new title count while A is displayed, and that B, Settings, an unfocused window, and a hidden document each leave A eligible. Run `pnpm exec vitest run packages/plugin-notifications/test/runtime.test.ts`.

## 2. Remove the cards and route eligible events to the OS

- [ ] 2.1 Delete `src/client/notice.tsx`, `src/client/notices.ts`, and `test/notices.test.ts`. Remove the `shell.overlay` registration from `src/client/index.tsx` and the store, expiry timer, Escape handling, and card callbacks from the runtime. Update `test/registration.test.ts` to verify zero plugin occupants in `shell.overlay`, one `dsh-studio-notifications` row in `settings.general.item`, and runtime startup before Settings opens.
- [ ] 2.2 Remove `ChannelPlan.notice` and the unfocused-window restriction from both delivery paths in `src/client/engine.ts` and `src/client/runtime.ts`. Verify in `test/engine.test.ts` and `test/runtime.test.ts` that each unviewed root interaction posts immediately, a repeated key posts once, child sessions stay silent, and an eligible finish posts while B or Settings has focus.
- [ ] 2.3 Preserve finish timing and delivery-time checks. Use a fake clock in `test/engine.test.ts` to verify the two-second quiet debounce, restart cancellation, five-second burst grouping, and summary count. Open and leave a queued session before delivery and verify it stays excluded. Verify an empty burst or a disabled master switch delivers nothing.
- [ ] 2.4 Base finished sound on the notifier's actual posting result. Test a short turn with a successful post and with a failed post despite granted permission. Verify sound only for the failed post when audio is enabled and unlocked. Cover a burst member over 15 seconds, a turn already running at first observation, and the shared five-second sound limit across immediate waits and finished bursts.
- [ ] 2.5 Remove `notice.*` and `interactionLabel` from `src/client/i18n.ts`, preserving the localized “Session” fallback for an untitled OS notification. Verify with runtime and notifier tests that single-session toasts use the session title and fixed event body, summaries disclose only the count, a single-session click selects that session when supported, and a summary click preserves the selection.
- [ ] 2.6 Verify waiting and title lifetimes in `test/runtime.test.ts`. Replacement closes the old tagged toast and counts the session once. Viewing or dismissing a waiting toast leaves the request pending. Answering it elsewhere closes the toast and clears its trace. Viewing a finished session clears its finished trace.
- [ ] 2.7 Verify degradation with the system switch off, permission `default` or `denied`, and the Notification interface absent. Assert that an eligible event retains its title count, can sound when audio is available and unlocked, and uses the title alone when audio cannot play. Retain the notifier, preferences, settings, sound, and title suites, including coverage for the three enabled defaults and saved choices under `dsh-setup-notifications`.
- [ ] 2.8 Update `packages/plugin-notifications/README.md` and `docs/plugins.md` with the exact viewing rule, Windows toast behavior while another chat or Settings has focus, and the title-only case. Remove instructions for cards and Escape dismissal. Verify with `pnpm exec biome check --write packages/plugin-notifications/README.md docs/plugins.md`.

## 3. Regenerate and verify the shipped plugin

- [ ] 3.1 With no live review running, run `pnpm build` to regenerate `packages/plugin-notifications/lib/**` before running the registration test, which loads `lib/client.js`. Run `pnpm exec vitest run packages/plugin-notifications/test` and verify the built client passes the registration checks and all retained suites pass.
- [ ] 3.2 Run `pnpm gen` to refresh `packages/setup/node_modules/@dsh-studio/plugin-notifications/**` and `packages/setup/cordis.patch.yml`. Verify `pnpm gen:check` passes and the setup still selects the plugin. Commit the generated differences from build and generation without hand-editing either tree.

## 4. Verify Windows Desktop delivery

- [ ] 4.1 Run `pnpm dogfood` and verify `install.ps1` succeeds against a copy of the Desktop profile. If the owner updates the live installation, installation is from external PowerShell with Desktop closed. Agent sessions must never install into or reload the live profile.
- [ ] 4.2 With OS notifications enabled and permission granted, record owner-visible evidence on Windows Desktop. A new question in A while B is focused must show exactly one native Windows toast for A and leave B selected. A turn finishing in A while Settings is open must show one native toast after grouping. Verify neither event displays an in-app card.
- [ ] 4.3 Repeat the reported question case and a finished turn while A is visible and focused. Record that neither event produces a toast, card, sound, or new title count. Use a fresh event in each case so an existing waiting count cannot mask the result.

## 5. Run the integration checks

- [ ] 5.1 Run `pnpm check` once on the pinned integration revision at the configured worker count, with no live review running. Verify typecheck, lint, build, and tests pass.
- [ ] 5.2 Verify `pnpm gen:check`, `pnpm validate:repo`, and `openspec validate remove-in-app-notification-channel --strict` all exit successfully on that revision.

## Workflow follow-up

- After task and integration reviews pass, run `pnpm reviews:check --change remove-in-app-notification-channel`. Sync the approved delta and archive after owner approval.
