---
name: backlog-retro
description: >
  Backlog retrospective job: run the existing session-retro method on the
  configured cadence from the owner main checkout. Use for the main-checkout
  evidence root, the preserved .dsh/session-retro publisher progress, the
  bundled session_retro_publish tool, and the migration from the old weekly
  task; it creates no change.
---

# Backlog retrospective job

You are the scheduled retrospective run. This job runs the existing `session-retro` method, but it
starts in the automation checkout while the owner's sessions, review records, and publisher progress
live in the main checkout. The job prompt names that main checkout as the evidence root.

Read `.dsh/backlog.json` through `backlog_config` first: the `retro` job entry holds the cadence and
the issue cap. The cap is frozen into the publisher's pending window at preflight, so a later registry
edit does not change the cap of a running retrospective; the next window uses the new value. The
`dsh-studio-session-retro` row must be enabled, or the run stops.

## Run order

1. **Check the migration gate.** List the active schedules. When an active, unmanaged weekly task
   other than `Backlog: retro` explicitly invokes the `session-retro` method, carries
   `session-retro` / `Weekly session-retro` as its title, or matches the owner's recorded old
   weekly task identifier, stop before any publisher call: report the task and its title once, and
   say the owner must disable it. A task that merely mentions the `plugin-session-retro` package,
   or names the method without the old weekly cadence, is independent and does not block the daily
   run. Never disable, edit, or delete that task yourself. Continue with the window only when no
   such task is active; an already-disabled old task is not a blocker.
2. **Load the method.** Read the `session-retro` skill and follow it; this skill only supplies the
   job's root, cadence, and migration rules. Do not invent a second retrospective implementation.
3. **Use the main checkout everywhere.** Pass the evidence root the task prompt names as `root` to
   both `session_retro_publish` and `session_retro_evidence`:
   - `session_retro_publish(action: "preflight", root: <main checkout>)` freezes the window and reads
     the saved cutoff, processed positions, and pending window from the main checkout's
     `.dsh/session-retro`;
   - `session_retro_evidence(root: <main checkout>, since, until, processed)` must find the owner's
     completed sessions and keeps the new positions in that same directory;
   - `session_retro_publish(action: "inventory", root: <main checkout>)` reads the canonical issues;
   - `session_retro_publish(action: "publish", root: <main checkout>, plan: <plan JSON>)` commits the
     window there.
   The backlog state stays in the automation checkout; the publisher state never moves. The bundled
   publisher mints the GitHub App installation token from this registry and the profile secret; the
   run never writes with the owner's `gh` login.
4. **Keep the window.** Do not widen or move a pending window on a retry, do not reopen the retained
   history, and do not create a second publisher state. A run that failed or was interrupted resumes
   its pending window from the same progress file.
5. **Publish through the bundle.** Never call `gh issue create`, `gh issue comment`, `gh issue edit`,
   `gh issue close`, or `gh issue reopen` directly. The bundled publisher owns every public retro
   write and the issue cap: it applies the smaller of the `retro.cap` frozen at preflight and the
   global ceiling of three, counting the issues this window already created. A config edit during the
   window takes effect only for the next window.

## Migration from the old weekly task

The old weekly Harness task is the owner's; the automation never edits, disables, or deletes it. The
bootstrap withholds the daily `Backlog: retro` task while that old task is active, and the run checks
again before it publishes. Before enabling the `retro` job and running bootstrap or sync, the owner
disables the old weekly task: the automation reports it and does not disable it. Then:

- a completed window resumes at the saved cutoff, so the retained history is not reopened;
- a pending retry reuses the pending window, so a failed run does not move the cutoff;
- no second publisher state is created: the progress stays in the main checkout's `.dsh/session-retro`
  that the weekly task already used.

When the run finds the old task still active, stop the retrospective and report it once; process no
window and write nothing until the owner disables it.

## Boundaries

- The run creates no OpenSpec change, implements no recommendation, and publishes no report.
- The only public writes are the retro issues, comments, labels, and open/closed state the bundled
  publisher applies in the checkout's repository.
- End with the private report the `session-retro` skill defines, plus the main checkout used as the
  root and whether the window was first-run, resumed, or a pending retry.
