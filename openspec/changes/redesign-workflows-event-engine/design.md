# Design

## Context

Codex review and local diagnostics on 7.6.3 found that ordinary event handling still depends on
accumulated run history. `recordNow` (`index.ts:4728-4819`) awaits `loadDefinitions`,
`recoverIfNeeded`, `ensureDueLoaded`, `seedTriggerIdentities`, `stableRunsCached` and
`acquireAdmission` before `evaluateEvent`. `tools/result` calls `record` for every tool result
(`index.ts:7032-7053`). `pendingObservations` then makes archive/merge/update_goal wait on those
records. Full redesign roadmap (transactional state, background worker) is captured below; this
change lands the first self-contained slice that removes the freeze path without changing gates.

## Goals / Non-Goals

**Goals:**
- Ordinary observational events never read run history, acquire workspace admission, wait recovery,
  seed identities, load auth, run Git or scan due state.
- Shadow trigger evaluations and write-involvement attribution remain correct.
- Add regression coverage proving admission is not taken for unmatched `tools/result`, and that an
  active `tool.result` definition still takes the serialized path.
- Update repository instructions so a broken Workflows hotfix cannot be shipped as fixed without
  full-lifecycle evidence and without bypassing validation.

**Non-Goals (follow-up engine migration outside this change):**
- Replacing file-backed runs with SQLite/transactional state and a separate background worker.
- Moving review/snapshot/Git/recovery work into a dedicated worker process.
- Changing public tool APIs, UI or portable approval formats.
- Archiving/releasing 7.7.0 before the full acceptance matrix passes.

## Decisions

1. **Classify before heavy work.** Inside `recordNow`, after cached `loadDefinitions` and
   `definitionEventsOf`, a fast lane applies when the event has no active definition whose trigger
   kind matches one of its definition events (and is not an `fs.change` event needing watcher task
   reconciliation). Fast lane evaluates shadow/observational definitions in memory, updates
   involvement for write observations, updates `specWritesBySession`, records the journal entry and
   starts the change watcher, then returns. It never constructs `prepareKnown`, never calls
   `recoverIfNeeded`, `seedTriggerIdentities`, `ensureAuth`, `stableRunsCached` or
   `acquireAdmission`.
2. **Conservative gate boundary.** Any active definition matching the event's trigger kind keeps
   the existing slow lane with admission, recovery, history and run-start logic unchanged. Custom
   active definitions that observe `tool.result` therefore remain correct.
3. **Involvement stays on the fast lane.** Write/edit `tools/result` observations still merge into
   session involvement (which already has per-path serialization in `involvement.ts`) so goal and
   archive gates see the change. Skip redundant disk reads when the in-memory involvement set is
   already known and no new change is present.
4. **No new dependency or storage format in this slice.** Run files and signatures stay compatible.
   A later phase can migrate to transactional storage behind the same event boundary.

## Risks / Trade-offs

- [Fast lane races a concurrent run-start in another process] → Fast lane never starts/reserves a
  run; it only evaluates and journals observations. Active trigger kinds always use the slow lane.
- [Shadow trigger dedupe state] → Evaluated in memory on the per-session queue as before.
- [Goal completion ordering] → `pendingObservations` still resolves after fast-lane involvement and
  journal scheduling, with no admission wait.
- [Transactional migration incomplete] → This change delivers the nonblocking event boundary and
  handler decoupling; transactional state and the background worker remain a tracked follow-up
  change and are not claimed by 7.7.0.

## Migration Plan

No data migration. Ship only after targeted and full checks; keep Workflows disabled in the live
profile until the full acceptance matrix passes. Rollback is a version downgrade.

## Open Questions

None for this slice; SQLite/worker feasibility is a later phase task.
