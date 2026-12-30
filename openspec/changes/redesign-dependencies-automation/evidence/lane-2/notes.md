# Lane 2 implementation notes

## Host availability intervals and runtime evidence seam

The journal stores `hostIntervals`: one entry per Host plugin process instance with `id`,
`startedAt`, optional clean `stoppedAt`, and `lastConfirmedAt` heartbeat. `start()` appends the
current instance interval; `reconcile()` (including every background tick) updates
`lastConfirmedAt` and persists the journal even when nothing else changes; `stopHostCleanly()`
(also invoked by shutdown disposal) records `stoppedAt`. A process that disappears without
`stoppedAt` is treated as confirmed alive only through its last heartbeat, unproven afterwards.

`evaluateHostAvailability(intervals, occurrenceStart, occurrenceEnd, nowMs, currentInstanceId)`
(default evidence) implements:

- `running` (proven standalone miss) only when one interval covers the whole window:
  `startedAt <= occurrenceStart` and confirmed end `>= occurrenceEnd`, where the current open
  interval ends at `now`, a clean interval ends at `stoppedAt`, and a crashed open interval ends at
  its last heartbeat. This confirms both a current Host alive through the window and a clean stop
  or heartbeat at/after the window end.
- `offline` only when a cleanly stopped interval ended `<= occurrenceStart`, a later launch starts
  `>= occurrenceEnd`, and no clean interval overlaps the window and no non-clean interval started
  before `occurrenceEnd` (an unproven crash can never prove offline).
- `unknown` for every other case (crash/restart ambiguity, partial overlap, missing evidence),
  without escalation.

`HostOptions.runtimeEvidence` accepts
`(occurrenceStart, occurrenceEnd, intervals) => 'running' | 'offline' | 'unknown'` (sync or async)
and is trusted as the verdict; production default passes the recorded intervals to
`evaluateHostAvailability`. Tests in `incidents.test.ts` and `review-fixes.test.ts` cover running
whole window, clean off whole window, crash/restart after window, partial overlap, clean stop after
window end, missing legacy evidence, and seam receipt of recorded intervals.

## Review-fix behavior

- Suppression observations: the journal containing the occurrence/evidence (and heartbeat) is
  written atomically before any `acknowledgeSuppressions` call. A failed journal write propagates
  without acknowledging, so observations remain replayable; a successful retry converges on the
  same occurrence key with no duplicate escalation. Observations matching an existing durable
  non-unknown occurrence are acknowledged only after the durable state is already present.
- Admission promotion: an existing occurrence is promotable only when it is `state: 'unknown'`,
  `scope: 'local'`, has no `startedAt`, `sessionId`, `processId`, `confirmedByOwner`, or
  `escalationKey`, and has no escalation record. A still-follower or blocked PC is refused without
  changing it; an authorized in-window admission replaces it with a fresh `started` occurrence and
  returns instructions. Started/completed/failed/blocked/skipped/interrupted/owner-confirmed states
  remain refused as `already-recorded`.
- Read-only status: `status()` never calls reconcile, Schedule, placement acknowledgements, or any
  state writer. It reads config, setup status, placement availability, repositories
  (`resolveRepositories`), journal, and bindings, and computes `nextRunAt` as the earliest next
  occurrence across persisted bindings' `frequency`/`timeZone`/`anchorAt` (only falling back to the
  current config rule when there are no valid bindings). Incidents `list`/`confirm` still run
  reconciliation before reading/confirming, as tool actions may update state.
- Stale started recovery: `admit` records the runtime `processId` on `started` occurrences.
  `processId` is process-scoped (`globalThis[Symbol.for('dsh-studio.plugin-dependencies.process-id')]`,
  created once per Host process; `HostOptions.hostProcessId` overrides it in tests) so HMR/plugin
  replacement in the same Host process keeps the same identity. `instanceId` remains per plugin
  instance for Host availability intervals. Reconciliation marks `started` occurrences from another
  Host process, legacy `started` occurrences older than the current `hostStartedAt`, or sessions
  reported dead as `state: 'unknown'`, `reason: 'interrupted'`. The production live-session default
  checks `ctx.get('agents').get(sessionId) !== undefined`, falling back to
  `ctx.get('sessions').get(sessionId)` when available; if neither service is available it returns
  unknown and never treats a live same-process occurrence as dead merely due to plugin reload.
  `HostOptions.sessionLive` remains an explicit seam. It never reruns or catches them up and
  admission refuses replays; an active `started` occurrence of a live session is left alone.
- Creation intents: `intents.json` stores one durable `CreationIntent` per repository
  (`repoId`, `title`, `taskTitle`, `workspaceId`, `frequency`, `timeZone`, `anchorAt`,
  `scheduleRevision`, `promptHash`, `createdAt`) before any Schedule/placement create call. After
  creation the binding is persisted before the intent is cleared. If binding persistence fails, the
  next reconcile finds an unoccupied task whose prompt equals the bootstrap prompt and title equals
  the expected task title, adopts it (ensuring `setLeaderOnly`/plain mark cleanup through the normal
  update path), and clears the intent. No candidate means retrying creation. A failed intent write
  prevents the create call. Stale intents for repositories with existing bindings are cleared.
  Recovery now runs in every reconcile mode including blocked: selected-repository matches are
  adopted (and paused by the blocked branch), deselected/unselected matches are deleted with their
  leader-only mark cleared, and no-candidate intents stay for allowed creation or blocked/deselect
  deferral. Multiple matching owned tasks log ambiguity, leave all tasks/intents untouched, and
  defer creation. If adoption binding persistence fails, the recovered binding stays in the
  in-memory binding set for this reconcile (so the blocked branch still pauses the task and the
  allowed branch still updates/ensures its mark), the intent stays on disk, the candidate is
  marked occupied to prevent duplicate creation, and the next reconcile retries adoption; a later
  successful save converges binding and intent (stale intent is cleared once the binding exists).
  Binding-save failures during reconcile/teardown are logged rather than aborting task lifecycle.
  Owned tasks are identified by the private bootstrap marker
  (`BOOTSTRAP_MARKER` / `isBootstrapPrompt`) plus the expected task title for intent matching.
- Teardown is catalog-marker based and runs even with empty bindings: row disable pauses every
  owned task (preserving intents); bundle removal deletes every owned task, clears every mark,
  removes bindings/intents for deleted tasks (keeping only intents matching failed deletions), and
  never touches user-owned tasks.
- Background lifecycle: `apply` installs a guarded periodic reconcile (`HostOptions.reconcileIntervalMs`,
  default 60,000 ms; `ctx.setInterval` when available, otherwise global `setInterval` with
  `unref()`), subscribes to `loader/volatile-update`, `schedule/changed`, `loader/config-update`,
  `plugin-manager/changed`, `hmr/reload`, and `session/event` (`turn/end`). Ticks coalesce while a
  reconcile is in flight, log errors without throwing, clear the timer/listeners on dispose, and
  await any in-flight tick. Each reconcile updates the Host heartbeat interval.
- Cordis property safety: `index.ts` reads `inject`, `effect`, `on`, `fiber`/`entry`, and
  `setInterval` only through guarded helpers that catch throwing service property getters (real
  DSH `std:timer` without `inject` throws `cannot get property "std:timer" without inject`).
  `ctx.get` calls in index/runtime are also wrapped. When the Host timer getter throws or is absent,
  the plugin falls back to `globalThis.setInterval` with `unref()` and `clearInterval` on dispose;
  a successfully started Host timer disposer is still used when available.
- Injectable writer seams for tests/faults: `writeBindings`, `writeJournal`, `writeIntents`,
  `hostInstanceId`, `sessionLive`, `reconcileIntervalMs`, and `runtimeEvidence`.

## Minimal ambiguity resolutions

- Standalone proven misses use cause/reason `not-started`; escalation keys and occurrence keys are
  both `${repoId}|${scheduledAt}`.
- `record` keeps the previous escalation URL when a later outcome omits `url`; blocked/dismissed
  notes are retained. `dismiss` is an alias for recording `dismissed`.
- `confirm` is idempotent: repeating it returns the existing escalation record without creating a
  duplicate; only `state: 'unknown'` + `scope: 'local'` occurrences are confirmable.
- `incidents list` returns all escalation records and the local unknown (confirmable) occurrences.
- Admission checks existing journal/escalation records before late recording; non-occurrence/late
  receipts record `skipped` only when their key is absent, and late/outside deliveries never
  overwrite existing local unknown evidence.
- A missing Schedule service still returns a read-only status snapshot (repositories, placement,
  journal escalations, binding/rule-based `nextRunAt`), while task provisioning/journal
  missed-occurrence work degrades conservatively.
- Suppressed reminders without `occurrenceAt`/`scheduledAt` stay unacknowledged because they cannot
  be attributed to a scheduled instant; observations with a bound task id and occurrence instant are
  recorded and acknowledged only after journal persistence.
- `status()`/`start`/`reconcile` share the per-state-directory promise lock used by
  admission/finish/incidents/teardown; state files are written by temp-file + rename.
