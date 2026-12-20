## Context

See `proposal.md` for the motivation. In the running Desktop app, `shell.overlay` listed
`dsh-studio-notifications` at order 60. The owner saw its “A question needs your answer”
card while that conversation occupied the main panel. This establishes the symptom.
It does not establish which runtime input misidentified the view.

Source paths below are relative to `packages/plugin-notifications/` unless stated otherwise.

## Observed inputs

Verified base build: `7.0.0-rc2` at `061d89104a8a04cf010cddd10399364c5d6b3099` on Windows
Desktop and Web with DSH `0.2.2-rc.2`. For an event in chat A, the runtime inputs at startup and at
delivery were:

| Displayed view | `document.hasFocus()` | `visibilityState` | `retainedBy.mainView` for A | `activePanelId` | `sessions` / `uiSession` / `layout` |
| --- | --- | --- | --- | --- | --- |
| Chat A open | `true` | `visible` | `1` | `null` | available at startup and delivery |
| Chat B open | `true` | `visible` | absent (`0`; B has `1`) | `null` | available at startup and delivery |
| Settings covers A | `true` | `visible` | `1` (still retained) | non-null (`settings` panel) | available at startup and delivery |
| Hidden window reporting focus | `true` | `hidden` | `1` | `null` | available at startup and delivery |

`src/client/index.tsx` declares `sessions`, `layout`, and `uiSession.sessionStatus` as required
injections, so `createRuntime` captures all three before `start()` and before Settings opens. The
runtime reads fresh snapshots through those faces on every run and subscribes to `sessions.list`,
`layout.panelInfo`, and `uiSession.sessionStatus` during startup. A missing panel source is read as
the conversation only as a defensive partial-host fallback; the observed hosts always expose it.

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

### Keep notification tags opaque and handle asynchronous post failure

The runtime maps each logical signal key (waiting session plus interaction key, single finished
session, or summary) to a runtime-local opaque tag allocated from a monotonic counter. The operating
system receives only that local token: `sessionId` and the interaction key never appear in
`NotificationOptions`, including `tag`. The map preserves waiting replacement (closing the old tag),
dismissal when the interaction is answered or gone, duplicate suppression, and reuse of a session's
tag so a new finish closes its previous single-session toast.

Constructing a `Notification` proves only that the constructor accepted the call, not that the OS
displayed it. The adapter attaches `onerror`, clears its active entry, detaches handlers on click,
replacement, or dismissal, and reports the failure through an optional callback. For a finished
delivery the runtime keeps one guard per event: a long turn that already claimed and played its
sound, a synchronous `false`, locked or disabled audio, and a rate-limited window never gain a
second sound from a repeated or late error. Otherwise the error handler claims the shared
five-second limit once and plays the fallback sound only while the master switch is still enabled
and at least one finished session from that event remains unseen in the engine. Viewing the
completed conversation or disabling notifications before the late error suppresses the sound; the
error handler itself leaves the title trace untouched.

## Risk posture

- **Deployment and trust boundary.** The plugin runs in the Desktop renderer and the Web GUI. The
  Harness process, profile, page, and the machine's OS notification centre are trusted; the plugin
  makes no network call, exposes no Host service, and stores no session text. A closed page is
  silent and an OS that suppresses toasts is outside the plugin; sound and the title trace remain
  local cues.
- **Data loss.** The only persisted data is three boolean preferences under
  `dsh-setup-notifications`; no session data is stored, so rollback (disabling the row) loses
  nothing and leaves the key inert. Losing a signal is data loss when a pending interaction or
  unseen finish leaves no title trace. Dismissing a waiting toast, expiring a finished toast, or a
  host title rewrite must not clear the trace or pending state.
- **Leak and exposure.** The OS title is the session title the window already shows; the body is
  the bundle's fixed event text, and a summary carries only an integer count. The tag is opaque
  metadata carrying no session id or interaction key; session identity travels only in the local
  activation handler. Any added message text, tool output, path, credential, or other session text
  in the visible payload is a P0 privacy defect; a session id or interaction key in tag/options is
  a P1 privacy defect to fix before archive.
- **Delivery failure.** A failed post disables only OS delivery for that event and never creates an
  in-app card. An asynchronous `onerror` is part of the posting result: the adapter reports it once
  and the runtime may play the single short-turn fallback sound within the shared rate limit.
- **Mis-delivery.** Signalling a child session, keeping a toast after its interaction is answered,
  or signalling the conversation the owner is viewing is P1. Duplicate delivery across open clients
  is P1 by declared limitation; keep one client open.
- **Accepted P1 budget.** One sound suppressed inside a burst; a summary opens no session; a goal
  resumed after the watchdog; a seeded fork treated as root; duplicate signals with two clients
  open; a Desktop window staying in the tray after activation; an owner-dismissed waiting toast
  leaving the title trace and pending state; OS Focus Assist suppressing a toast.

## Risks / Trade-offs

- Unit tests can confirm a post was requested. Desktop acceptance must also observe a native
  Windows toast for chat A while B or Settings is focused, and silence while A is displayed.
  Exercise the reported question case and a finished turn without reloading the owner's profile.
- If the OS cannot post and audio is locked or disabled, the page title is the only cue.
  Cover this case alongside a rejected post with unlocked audio, both for a synchronous `false`
  and for an asynchronous `onerror` after a successful constructor.

## Migration Plan

Keep the settings row ID, three switches, defaults, and `dsh-setup-notifications` key.
Update `packages/plugin-notifications/README.md` and `docs/plugins.md` to describe the new
routing and title-only case. Regenerate `packages/plugin-notifications/lib/**` and
`packages/setup/node_modules/@dsh-studio/plugin-notifications/**` through the repository
build and generation commands. Existing profiles require no edits.
