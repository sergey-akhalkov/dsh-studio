# @dsh-studio/plugin-notifications

Client-only bundle mounted as row `dsh-studio-notifications`. It reads the client `uiSession`
session status that already drives the sidebar state dot and adds ambient delivery on the Web GUI
and the Desktop app:

- **Finished turn.** A root session that goes from running to not running signals after a 2 s
  debounce; a restart inside the window cancels the pending signal, and the next stop gets its own
  full window. A goal resumed after the 60 s `goal-continuity` watchdog can signal again.
- **Pending interaction.** An approval, question, or plan review that appears signals immediately,
  keyed by the session and the interaction key, and stays until answered or gone. Replacing one
  interaction with another closes the previous tagged notification and leaves one actionable toast.
- **Viewing rule.** A session counts as viewed only while the document is visible and focused, the
  main panel shows a conversation, and that conversation belongs to the affected session. A new
  question, approval, plan review, or finished turn in that view delivers nothing: no toast, no
  sound, no new title count. Another chat, another panel such as Settings, an unfocused window, or
  `document.visibilityState === 'hidden'` leaves the event eligible for the operating-system
  notification. On Windows Desktop that means a question in chat A while chat B — or Settings —
  is focused shows one native toast for A and leaves B selected.
- **Channels.** A native operating-system notification, a synthesized two-tone sound, and an `(n)`
  page-title counter. There is no in-app card and no second delivery path. One tagged toast per
  signal; a repeated observation posts nothing new. Finished turns coalesce for 5 s into one
  summary. At most one sound plays in 5 s across waits and finishes. A short finished turn plays no
  sound when its toast was posted; a post that did not succeed, a permission that is unset or
  denied, the system switch being off, or a missing interface leaves the title to carry the signal
  and plays the sound when audio is enabled and unlocked. A delivered turn longer than 15 s also
  sounds, and a turn already running when the page loaded counts as long.
- **Preferences.** One row in Settings → General (notifications, sound, system notifications) with
  a permission control, stored in the page under `dsh-setup-notifications`; all three default on.
  A missing or blocked preference store keeps delivery and changes working for the current page.

The operating-system notification uses the session title as its title and one fixed event line as
its body; the body never adds message text, tool output, a path, or a credential, and a summary uses
only an integer count, never a session title. A duplicate signal replaces its tagged notification
instead of stacking a second one. Dismissing a waiting toast clears neither the pending state nor
the title trace, while answering the interaction closes it; a finished toast may expire with its
title trace intact. Activation
calls `window.focus()` and selects the session when the safe `uiWorkspace.openSession` service is
available; a Desktop window hidden in the tray is restored only by the tray, so activation changes
what the window shows when it returns. A summary activation opens no session.

With no toast and no sound left to deliver, the page title is the only cue. Clients of one origin
are not coordinated: each open tab decides and delivers independently, so two open tabs may each
notify. Keep one client open. A closed page delivers nothing; the Telegram bridge owns remote
delivery.

No Host service, no network, no credential, and no stored session text. Rollback is disabling the
row; the stored preference key stays inert.
