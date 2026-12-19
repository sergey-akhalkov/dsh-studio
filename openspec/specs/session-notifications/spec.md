# session-notifications Specification

## Purpose
Defines when a running DSH GUI gets the owner's attention: which session events raise a signal, which
channels deliver it on the Web GUI and the Desktop app, when it stays silent, and how it degrades when
a channel is unavailable. It closes the gap between "the state dot changed" and "the owner, who is in
another application, learns about it".

## Requirements

### Requirement: Finished-turn signal

The system SHALL raise one finished signal for a root session's stop after a quiet debounce. Every
observed restart SHALL invalidate a pending signal, and the next stop SHALL get its own full window; a
stop superseded by a restart MUST NOT signal. A resumption after the debounce MAY signal, because the
goal watchdog continues a goal after a longer idle period.

#### Scenario: Turn finishes while another application is in front

- **WHEN** a root session stops running and the client is not focused on it
- **THEN** one finished signal is delivered for that session

#### Scenario: Restart inside the window

- **WHEN** a session stops, restarts inside the debounce window, and stops again
- **THEN** exactly one signal is delivered, after the second stop's full window, and the superseded
  stop never signals

### Requirement: Pending-interaction signal

For an unviewed root session, the system SHALL signal a new pending approval, question, or plan
review immediately, keyed by session and interaction. A replacement SHALL close the previous
tagged notification and leave at most one actionable OS notification for the new interaction.
Answering the interaction or observing its absence in a fresh snapshot SHALL close its
notification and clear its waiting trace.

#### Scenario: Approval appears while the owner is away

- **WHEN** an unviewed root session acquires a pending approval and OS delivery is available
- **THEN** the client posts one waiting notification immediately and the title counts the session
  until the approval is answered or disappears

#### Scenario: One interaction replaces another

- **WHEN** a snapshot replaces approval A with question B in an unviewed session without an empty
  snapshot between them, and OS delivery is available
- **THEN** the previous notification closes, only B's notification is actionable, and the page
  title counts the session once

#### Scenario: Interaction answered elsewhere

- **WHEN** a pending interaction of a signalled session disappears in a fresh snapshot because it
  was answered through another client or another tab
- **THEN** any outstanding tagged notification closes, its waiting trace clears, and no new
  signal is raised

### Requirement: Suppression while the owner is looking

The client SHALL treat a session as viewed only when the document is visible and focused,
the main panel shows a conversation, and that conversation belongs to the affected session.
A new event in that view MUST NOT deliver through any channel. Another chat, another panel,
an unfocused window, or `visibilityState === 'hidden'` SHALL leave the event eligible for
OS delivery, subject to preferences, permission, and platform support.

#### Scenario: Answer visible on screen

- **WHEN** a turn finishes in the conversation displayed by the focused, visible client
- **THEN** no notification or sound is delivered and no finished title count is added

#### Scenario: Question arrives in the conversation being watched

- **WHEN** a new question appears in chat A while the focused, visible Desktop window displays
  chat A in its main conversation panel
- **THEN** no toast, card, or sound appears and the question adds no title count

#### Scenario: Settings panel is open

- **WHEN** a session finishes while Settings covers its conversation in the focused window,
  the session remains unviewed through delivery, and OS delivery is available
- **THEN** the client posts the finished OS notification even though it still retains that session

### Requirement: One delivery path per event

For an eligible event outside the viewed conversation, each client SHALL post one tagged OS
notification when the system switch is enabled, permission is granted, and the platform accepts
the post. Finished events MAY share one burst notification. Reobserving the same signal MUST NOT
duplicate it. The plugin MUST NOT display an in-app card, including when OS delivery fails.

#### Scenario: Unfocused window

- **WHEN** a finished or waiting signal fires while the window is unfocused and OS delivery is available
- **THEN** the client posts exactly one OS notification

#### Scenario: Hidden window

- **WHEN** a signal fires with OS delivery available while `document.visibilityState` is `hidden`,
  even if the platform reports focus
- **THEN** the client posts exactly one OS notification

#### Scenario: Focused window

- **WHEN** Windows Desktop is focused on chat B, chat A requests input, and OS delivery is available
- **THEN** one native Windows toast appears for chat A while chat B stays selected

#### Scenario: Permission denied

- **WHEN** a signal fires while the window is unfocused and notification permission is denied or
  the Notification interface is absent
- **THEN** no OS notification or in-app card appears, the title records the signal, and eligible
  sound may play

#### Scenario: Duplicate observation

- **WHEN** the client observes the same previously signalled pending interaction again
- **THEN** it posts no second notification and does not add another title count

### Requirement: Multiple clients of one origin

The system SHALL NOT coordinate between clients of the same origin. Each open client SHALL decide and
deliver independently, so more than one client open at once MAY deliver the same signal. The system
MUST NOT claim origin-wide single delivery, and the documentation SHALL state the limit and recommend
one open client.

#### Scenario: Two tabs open

- **WHEN** two tabs of one origin observe the same session finish
- **THEN** each may deliver its own signal and neither is required to suppress for the other

### Requirement: Notification channels

The plugin SHALL provide exactly three cues: OS notification, sound, and page-title counter.
It MUST NOT register or render a notification-card overlay. For a signalled waiting interaction,
it SHALL request OS persistence where supported and retain the title count until resolution.
Dismissing the toast MUST NOT clear pending state. Resolution SHALL close any outstanding tagged
toast. A finished OS notification MAY expire.

#### Scenario: Owner dismisses the operating-system notification

- **WHEN** the owner dismisses a waiting notification while the interaction is still pending
- **THEN** the title trace and pending state remain, and answering the interaction clears them

#### Scenario: Signal expires

- **WHEN** a finished OS notification expires while its session stays unviewed
- **THEN** the title still counts that session and the session state is unchanged

#### Scenario: Plugin registers its client UI

- **WHEN** the notifications plugin starts
- **THEN** `settings.general.item` contains its settings row and `shell.overlay` contains no
  `dsh-studio-notifications` occupant

### Requirement: Finished-signal precedence

After the two-second quiet debounce, an eligible finish SHALL leave a title trace until viewed
and SHALL use the OS channel when available. Subject to the sound rate limit, the client SHALL
play enabled, available, unlocked sound if the OS post did not succeed or a delivered burst
member ran longer than 15 seconds. Otherwise it MUST NOT play finished sound. A turn already
running at first observation SHALL count as long.

#### Scenario: Short turn with the operating-system channel available

- **WHEN** a five-second turn finishes while the window is hidden and the OS post succeeds
- **THEN** the OS notification and title trace carry the signal and no sound plays

#### Scenario: Short turn without operating-system permission

- **WHEN** a five-second turn finishes unfocused, permission is unset, audio is enabled and
  unlocked, and the sound rate limit permits playback
- **THEN** the sound plays and the title counts the session

#### Scenario: Turn started before the page loaded

- **WHEN** the client first observes a session already running and it stops two seconds later
- **THEN** the turn counts as long for sound eligibility even if its OS post succeeds

#### Scenario: Granted permission but the post fails

- **WHEN** a short unviewed turn finishes, the OS adapter reports a failed post despite granted
  permission, and enabled, unlocked audio can play within the rate limit
- **THEN** the client plays one sound and retains the title trace

### Requirement: A signal is never invisible

Each unsuppressed signal SHALL leave a page-title trace and SHALL use the OS or sound channel
when its delivery rules permit. When neither can deliver, the title SHALL carry the signal
alone. The trace SHALL survive a host rewrite of the document title. Clearing the trace SHALL
preserve the host's latest title.

#### Scenario: Audio locked and permission unset

- **WHEN** a turn finishes unfocused before any user gesture and OS permission is unset
- **THEN** the title alone carries the finished session and no channel throws

#### Scenario: Host rewrites the title

- **WHEN** the host rewrites the document title while an unseen finished session remains
- **THEN** the trace is reapplied, and viewing the session removes it and keeps the host's latest title

### Requirement: Trace lifetimes

Viewing a session SHALL clear its unseen finished trace and MUST NOT clear an existing waiting
trace. A waiting trace SHALL persist until its interaction is answered or gone from a fresh
snapshot, including after the owner dismisses the OS notification.

#### Scenario: Approval opened but not answered

- **WHEN** the owner opens a session with a previously signalled approval and does not answer it
- **THEN** the title continues to count that pending session

#### Scenario: Approval answered after viewing

- **WHEN** the owner answers that approval
- **THEN** its waiting trace clears, any outstanding tagged notification closes, and no new signal is raised

### Requirement: Operating-system notification content

The operating-system notification SHALL use the session title as its title, so the owner can tell
which session needs attention, and the bundle's fixed short event text as its body. The body MUST NOT
add message text, tool output, a path, or a credential, and no session content beyond the title the
GUI already shows SHALL be included. An integer count of settled sessions SHALL be the only variable a
summary may add, and a summary SHALL name no single session. The session identity SHALL travel only in
the activation handler.

#### Scenario: Waiting interaction from a named session

- **WHEN** an approval waits in a session titled "Fix the parser" while the window is unfocused
- **THEN** the operating-system notification title is "Fix the parser" and its body names the approval

#### Scenario: Summary of three sessions

- **WHEN** three sessions finish within the coalescing window
- **THEN** the operating-system notification reports the count of three and names no single session

#### Scenario: Event text carries no session content

- **WHEN** a session whose message contains a path or a secret-like value finishes unfocused
- **THEN** the operating-system notification body stays the fixed event text and no message text, tool
  output, path, or credential is added

### Requirement: Burst coalescing

The system SHALL group eligible finishes within five seconds into one delivery and summarize
multiple surviving sessions by count. Waiting signals MUST NOT be combined or delayed by a
burst. A burst SHALL play one sound if any member qualifies and the rate limit permits it.
Waiting and finished signals together MUST NOT play sound more than once in five seconds.

#### Scenario: Several short sessions finish together

- **WHEN** three unviewed five-second turns finish within the burst window and OS delivery succeeds
- **THEN** the client posts one summary with a count of three and plays no sound

#### Scenario: Burst with one long turn

- **WHEN** a multi-session burst includes a turn longer than 15 seconds, OS delivery succeeds,
  and enabled, unlocked audio can play within the rate limit
- **THEN** the client posts one summary and plays one sound

#### Scenario: Mixed burst

- **WHEN** one short unviewed session finishes and two other unviewed sessions request approval
  within the same five-second window, OS posts succeed, and sound is enabled, unlocked, and
  initially outside the rate limit
- **THEN** each approval gets its own immediate waiting notification, the finish gets one
  notification after grouping, and only one sound plays

### Requirement: Delivery-time recheck

A session observed as viewed SHALL be removed from a queued burst immediately, in addition to the
final check. Before a coalesced burst is delivered, the system SHALL recheck the master switch and the
visible conversation, drop sessions now viewed, recompute the count, and deliver nothing when the
batch is empty.

#### Scenario: Session viewed before the burst fires

- **WHEN** a session finishes and the owner opens it before the coalescing window closes
- **THEN** the burst omits that session, and it delivers nothing when that session was the only member

#### Scenario: Session opened and left again

- **WHEN** a session finishes, the owner opens it, and the owner switches to another session before
  the burst fires
- **THEN** the burst still omits the opened session

#### Scenario: Notifications disabled before the burst fires

- **WHEN** the owner turns the master switch off before a queued burst is delivered
- **THEN** the burst delivers nothing

### Requirement: Opening the signalled session

Activating an OS notification SHALL call `window.focus()`. For a single session, activation
SHALL select only that session when a safe opening service is available. Without that service
it SHALL only request focus. A multi-session summary MUST NOT change the selection. On Desktop,
restoration of a tray-hidden window SHALL remain with the tray.

#### Scenario: Click on a waiting notification in the browser

- **WHEN** the owner activates a waiting OS notification and the browser permits focus and session selection
- **THEN** the window comes to the front and the signalled session becomes the retained session

#### Scenario: Click on a notification while the Desktop window is in the tray

- **WHEN** the owner activates a single-session notification while the native window is hidden
  and the session-opening service is available
- **THEN** the session is selected and the window is restored only by the tray

#### Scenario: Click on a burst summary in the browser

- **WHEN** the owner activates the summary notification of three settled sessions and the browser permits focus
- **THEN** the window comes to the front and no session is opened

#### Scenario: Click on a burst summary while the Desktop window is in the tray

- **WHEN** the owner activates a summary while the native window is hidden in the tray
- **THEN** the window stays hidden, no session is opened, and the current selection is unchanged

### Requirement: Preferences and defaults

The system SHALL offer one preference row in Settings → General with a master switch, a sound switch,
and an operating-system switch, and the three SHALL default to enabled so a new machine delivers
signals without visiting Settings. A disabled master switch SHALL suppress every channel. Preferences
SHALL persist across a reload of the same origin.

#### Scenario: Fresh installation

- **WHEN** the plugin loads for the first time on a machine with no stored preferences
- **THEN** all three switches are enabled

#### Scenario: Notifications disabled

- **WHEN** the owner turns the master switch off and a turn finishes
- **THEN** no channel delivers a signal

### Requirement: Storage unavailability

The system SHALL guard acquisition of its preference store. When access throws or returns no store, it
SHALL use the three in-memory defaults and SHALL keep delivery and preference changes working for the
current page.

#### Scenario: Preference store access throws

- **WHEN** acquiring the preference store throws during startup
- **THEN** the three defaults apply, delivery works, and a preference change applies for the current
  page

### Requirement: Permission and degradation

Permission `default` or `denied`, a missing Notification interface, or a failed post SHALL
disable only OS delivery for that event. Settings SHALL offer one permission-request control
in the `default` state and the corresponding hint in denied or unsupported states. Audio SHALL
stay silent until unlocked by a user gesture, with the first gesture attempting the unlock.
Missing audio support MUST NOT prevent OS delivery or title updates.

#### Scenario: Permission not yet asked

- **WHEN** an eligible event occurs with permission `default`
- **THEN** the title records it, eligible sound may play, and Settings offers one permission-request button

#### Scenario: Notification interface unavailable

- **WHEN** an eligible event occurs on a surface without the Notification interface
- **THEN** the title and eligible sound carry it, Settings shows the unsupported hint, and no
  delivery error is surfaced to the owner

### Requirement: Root sessions only

The system SHALL signal sessions the client catalog identifies as roots: a session with a parent, or
with a subagent origin, is not a root and MUST NOT signal. A seeded fork carries no lineage in the
catalog and SHALL be treated as a root session; the system does not claim to distinguish it from a
fresh session.

#### Scenario: Subagent row present in the catalog

- **WHEN** a subagent child listed in the client catalog settles while its parent continues running
- **THEN** no attention signal is raised for that child

#### Scenario: Seeded fork settles

- **WHEN** a seeded fork with no parent and no subagent origin settles
- **THEN** it is treated as a root session and may raise a finished signal

### Requirement: Surface parity

The browser Web GUI and the Desktop app SHALL signal the same events with the same channels. The two
surfaces MUST differ only in channel availability and permission state, never in which session events
raise a signal.

#### Scenario: Desktop window hidden in the tray

- **WHEN** a turn finishes while the Desktop window is hidden in the tray and the renderer is alive
- **THEN** the operating-system notification and the sound are delivered exactly as for an unfocused
  browser window
