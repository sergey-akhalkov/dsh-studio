# Design

## Context

The shipped setup keeps `reviewAutostart: false`, so the close starts no reviewer and every due
review unit needs an explicit `workflows start` call. That call carries one `definitionId`, prepares
one snapshot, enqueues one run, and returns only after the provider activated its child
(`packages/plugin-workflows/src/host/tools.ts:277-304`,
`packages/plugin-workflows/src/host/review-scheduler.ts:1267-1368`,
`packages/plugin-workflows/src/host/review-queue.ts:449-452`). The review queue itself has no
concurrency limit and no waiting list (`review-queue.ts:3-9,691-708`); its only serialization is a
shared unit key (`review-scheduler.ts:210-228`) and the section-versus-covered-task overlap rule
(`review-scheduler.ts:1124-1163`). The latency the owner sees is caller-side: one start per call,
each call awaited to activation.

## Decisions

1. **Extend the existing `start` action with one optional field.** `all: true` selects the batch
   form; `definitionId` stays required otherwise. No new tool, no new action, and an omitted
   `definitionId` without `all: true` still refuses, so a batch never happens by accident.
2. **Select the units the engine already computes.** The batch enumerates due rows from the same
   helpers the close and the panel use (`index.ts:11131` `dueRowsOf`, `reviewUnits`), ordered
   deterministically: whole-scope units by phase then change name, then task-scope units by change
   name and task number or section key.
3. **Fan out with `Promise.allSettled` over the existing explicit-start path.** Every selected
   unit's start is invoked before any is awaited, so the call's wall clock is the slowest admission.
   The scheduler, the queue, records, snapshots, and provider routing are untouched.
4. **Every unit passes the tool's existing start gates first.** The tool branch, not the host start
   path, is where `allowModelStart` and the high-risk user confirmation are enforced
   (`packages/plugin-workflows/src/host/tools.ts:282-294`; main requirement at
   `openspec/specs/workflows/spec.md:675`). The batch therefore applies those checks itself and
   reports such a unit as refused without asking and without starting it, so a batch never bypasses
   a gate the per-unit form enforces.
5. **Keep awaiting admission inside each start.** Returning at admission would shorten the call but
   change what the tool reports and what its tests assert, with no acceptance benefit. Rejected.
6. **Do not change the automatic-start default.** The owner chose the explicit batch path;
   `reviewAutostart` stays `false`, and the close, the panel, and the per-unit form keep their
   behavior.
7. **Bound the report.** At most 12 unit lines and 200 characters per line, plus a remainder line;
   one unit's failure is a refusal line, never a failed call.

## Alternatives considered

- **Configuration only (`reviewAutostart: true`).** Zero code and fully automatic, but it changes
  behavior for every installed machine and spends tokens without a call, and it does not make one
  explicit call start several units. Rejected by the owner.
- **A separate `start-due` action.** Clearer naming, more surface to document, authorize, and test.
  Rejected for one optional boolean.
- **Batch-aware scheduler.** The scheduler already starts everything it is given; the caller is the
  bottleneck. Rejected as unnecessary.
- **Return at admission.** Faster result, weaker contract. Rejected.

## What stays serial, and why

- Rounds of one unit: one durable reviewer child and its thread per unit
  (`packages/plugin-workflows/src/host/review-roles.ts:5-10`).
- A section run and its covered per-task runs: one stable snapshot unit path, coverage overlap is
  refused (`review-scheduler.ts:1124-1163`).
- A transient provider failure: backoff 5 s to 60 s, at most three attempts, then the configured
  fallback (`review-queue.ts:767-773`, `packages/setup/defaults.yml:283-287`).

## Risks

- N concurrent reviewer children cost N times the tokens and load; only the caller's choice to use
  the batch limits that, and the provider routes are unchanged.
- A provider child limit turns some starts into transient failures; they already retry with backoff
  and the fallback, and the batch reports the unit, not a hard failure.
- N snapshots exist at once (disk and `git worktree` lock contention); snapshots stay per unit and
  keep their existing lifetime.
- A large due list could produce an oversized response; the line cap and remainder line bound it.

## Envelope

- Happy path: a session with several due review units calls `workflows start` with `all: true` and
  receives one bounded line per unit while the units progress concurrently.
- Acceptance scenario: two due units of different definitions (a whole-scope spec unit and a task
  lane) both admit before either settles, observed through the fake reviewer seam.
- The change does not claim: an engine concurrency limit, changed provider capacity, automatic
  starts, cross-workspace or cross-session selection, panel changes, or any change to what a review
  verdict means. It also does not claim a bound on provider-side activation time.

## Verification

- New regression test: the real tool against the fake reviewer seam with two due units, where the
  first unit's activation is held on a barrier released by the second start — a sequential
  `for … await` loop times out and only a concurrent fan-out completes; assert both start
  invocations are recorded before the first activation resolves.
- New gate test: a selected definition with `allowModelStart: false` and a high-risk definition are
  each reported refused, and no run is started for either.
- Existing suites: `packages/plugin-workflows/test/tools.test.ts`,
  `packages/plugin-workflows/test/host-wiring.test.ts`, and the "one pass" expectations in
  `packages/plugin-workflows/test/acceptance.test.ts`.
- `openspec validate parallelize-review-starts --strict` and the repository gate on the integration
  batch.
