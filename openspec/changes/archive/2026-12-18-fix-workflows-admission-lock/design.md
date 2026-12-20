# Design

## Context

See `proposal.md`. The pre-execute hook currently awaits startup recovery, seeds trigger identities,
and unconditionally takes the workspace `admission` file lock even when the observed event matches no
installed definition. The lock is held across definition evaluation, journal writes, and run/review
admission, so unrelated tool calls serialize and fail on the 30-second timeout. The journal also
lists and stats every retained event file on each append, and merge classification spawns
`git rev-parse` for every shell command.

## Goals / Non-Goals

**Goals:**

- Make unmatched tool calls take a bounded fast path with no admission lock, recovery wait, history
  read, or seeding.
- Keep cross-process safety for matching events, archive gates, and run mutations.
- Keep automatic startup recovery and journal observability working without putting their cost on
  every tool call.

**Non-Goals:**

- Replacing the file-lock mechanism or the run-store format in this hotfix.
- Removing the existing archive/intake/review gates or changing their decisions.
- The larger event-driven redesign (follow-up minor release).

## Decisions

1. **Compute `couldAct` before slow work, then branch.** Evaluate installed definitions against the
   observed event with `isDuplicate: () => false`. If nothing can match, no run can start or resume:
   record the same trigger evaluation rows directly and continue. If something can match, keep the
   existing recovery, seeding, history preparation, admission hold, and start/resume logic.
   Alternative: make the lock optional on timeout. Rejected because matching gates must stay
   fail-closed and still need mutual exclusion.
2. **Start recovery eagerly but await only when it can affect the decision.** Keep the existing
   background `recoverIfNeeded` invocation; non-matching calls do not await it. Matching events and
   archive authorization await it before reading run evidence.
3. **Preserve observability.** The fast path still records unmatched trigger evaluation rows in the
   session journal, outside the admission lock; the journal already serializes writes per workspace
   and uses atomic line appends.
4. **Filter merge classification cheaply.** Run the pure command parser before querying the current
   Git branch; only merge-shaped commands reach Git.
5. **Bound journal maintenance.** Track recent per-file sizes in memory so rotation still happens at
   the session cap, and prune on the first append, when the estimated workspace size reaches the cap,
   or on a time interval for retention. Alternative: make journal writes fire-and-forget. Rejected
   because tests and observers expect the append result and ordering.

## Risks / Trade-offs

- [Concurrent processes appending the journal] → Existing per-line `appendFile` atomicity and
  per-workspace queue are unchanged; maintenance still serializes inside the queue.
- [An unmatched event could actually mutate workflow state] → Any definition that can match takes the
  slow path; unmatched rows start no run and write no run/receipt state.
- [Recovery still races a matching event] → Matching events and archive checks explicitly await the
  cached recovery promise before deciding, as before.
- [Archived runs with stale status during background recovery] → Archive path awaits recovery before
  reading run evidence.

## Migration Plan

Ship as a patch release. No stored data migration is needed. Rollback is a version downgrade.
