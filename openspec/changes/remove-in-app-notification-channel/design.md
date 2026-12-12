## Context

See `proposal.md` for the motivation. In the running Desktop app, `shell.overlay` listed
`dsh-studio-notifications` at order 60. The owner saw its “A question needs your answer”
card while that conversation occupied the main panel. This establishes the symptom.
It does not establish which runtime input misidentified the view.

Source paths below are relative to `packages/plugin-notifications/` unless stated otherwise.

## Goals / Non-Goals

- Deliver a native Windows toast for an eligible event outside the affected conversation,
  including when another chat or Settings has focus. Apply the same rule on Web.
- Remove every part of the in-app card channel. Preserve sound, the title counter, existing
  preferences, root-session filtering, tagged cleanup, activation, and notification privacy.
- DSH sidebar indicators, update notifications, and cross-client coordination are outside scope.

## Decisions

### Remove the overlay registration and its dependencies

In `src/client/index.tsx:37`, remove the `shell.overlay` registration. Keep runtime startup
independent of the `settings.general.item` registration so an owner need never open Settings
to receive a toast. Delete `src/client/notice.tsx`, `src/client/notices.ts`, and
`test/notices.test.ts`. Remove card-only assertions, store subscriptions, expiry scheduling,
dismissal callbacks, and the `notice` member of `ChannelPlan` in `src/client/engine.ts:55`.

Remove `notice.*` and `interactionLabel` from `src/client/i18n.ts`. The runtime also uses
`notice.untitled` for OS titles, so preserve its localized “Session” fallback under an OS key.
Keep the focus and session-opening callbacks used by native toast activation.

Hiding the overlay would retain its store, timers, and tests. Removing the plugin would
also remove the OS adapter and the settings the owner uses.

### Decide suppression from the conversation actually displayed

`src/client/runtime.ts:163` captures `sessions`, `uiSession`, and `layout` at startup.
At line 216 it uses `retainedBy.mainView` to identify a session and `panelInfo` to identify
the conversation panel. The service catalog alone cannot establish that these properties
are available at startup or identify the displayed chat at delivery.

Compare the runtime inputs with three actual views for an event in chat A: A visible,
B visible, and Settings open over A. Verify focus, document visibility, panel identity,
and session ID. Correct the input or subscription shown to be wrong. Use the same rule
for immediate waiting events and for removing viewed sessions from queued finishes.

Focus alone would suppress chat A's toast while viewing B. Retention alone could suppress
it while Settings covers A. Testing only `engine.ts` with a supplied session ID would miss
either runtime error.

### Use the existing OS adapter and its posting result

In `src/client/engine.ts:215` and `:298`, remove the unfocused-window condition after the
viewing check. Route eligible waiting events and finished bursts through the existing
notifier in `src/client/runtime.ts:306`. Keep tags, replacement, cleanup, fixed event
bodies, single-session activation, and focus-only activation for multi-session summaries.

Use the adapter's posting result when deciding finished sound. Permission can be granted
and the post can still fail. Apply the existing audio checks and shared rate limit once.
Waiting sound remains independent of OS success. The title counter follows session state.

Choosing finished sound from permission alone would lose the sound on a failed short-turn
post. A separate Electron sender would duplicate delivery and activation logic across surfaces.

## Risks / Trade-offs

- Unit tests can confirm a post was requested. Desktop acceptance must also observe a native
  Windows toast for chat A while B or Settings is focused, and silence while A is displayed.
  Exercise the reported question case and a finished turn without reloading the owner's profile.
- If the OS cannot post and audio is locked or disabled, the page title is the only cue.
  Cover this case alongside a rejected post with unlocked audio.

## Migration Plan

Keep the settings row ID, three switches, defaults, and `dsh-setup-notifications` key.
Update `packages/plugin-notifications/README.md` and `docs/plugins.md` to describe the new
routing and title-only case. Regenerate `packages/plugin-notifications/lib/**` and
`packages/setup/node_modules/@dsh-studio/plugin-notifications/**` through the repository
build and generation commands. Existing profiles require no edits.
