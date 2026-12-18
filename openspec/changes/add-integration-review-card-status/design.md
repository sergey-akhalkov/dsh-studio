# Design

## Context

See `proposal.md` — Why. The change card's review chips come from the workflows review-status
service: `summaries()` reads the whole-spec record, compares its digest with the change-artifact
digest, and counts portable task-review coverage (`packages/plugin-workflows/src/host/review-status.ts`).
The client renders the `spec` and `tasks` units and the live entries from the engine's live route
(`packages/plugin-openspec/src/client/panel.ts`).

The integration review record is `.dsh/workflows/records/integration-review/<change>/integration.json`
with rule `integration-review`, phase `integration`, scope `whole`, verdict `PASS`, `FINDINGS`, or
`ERROR`, and digest `current-worktree`
(`packages/plugin-workflows/assets/definitions/integration-review.json`).
The gate decides its currentness with `verifyEvidence` at the scoped worktree digest and, for a
record that names a `reviewedHead`, with `reviewedRevisionError` for the committed inputs
(`packages/plugin-workflows/src/host/evidence.ts`), and the agent archive requires a current `PASS`
only when the task list is non-empty and fully checked and the installed definition is owned
(`packages/plugin-workflows/src/host/index.ts:10101-10136`). The card already renders the live
integration unit as `AI code review · N` (`openspec/specs/openspec-panel/spec.md:695-713`); no
settled integration unit exists.

## Goals / Non-Goals

**Goals:**

- A settled integration unit on an active change row, gated by the same obligation the archive gate
  enforces.
- The card's standard `PASS` currentness uses the archive gate's shared integration coverage decision
  and conflict-resolution obligation (scoped or full digest, a verified clean base update, and any
  outstanding `review-required` conflict resolution), plus a card-only requirement after a clean base
  update that the current change-artifact digest and reviewed worktree match the resulting branch
  head. The card is intentionally stricter than the commit-bound shared check for an uncommitted self
  edit; `FINDINGS` and `ERROR` stay judged at the digest the record binds.
- An additive payload that keeps every older client and every row without the unit rendering as
  before.

**Non-Goals:**

- Renaming the live `AI code review · N` label or changing live-review behavior.
- A review-start route or a new cache; the click stays a composer draft.
- Archived rows, the Workflows panel feed, and the archive gate itself.
- The user-clicked archive override, which stays the explicit human decision.

## Decisions

**D1 — Show the unit only when the obligation exists.** The summary computes the unit only while the
installed `integration-review` definition is owned and the change's plan has at least one task and
every numbered task is checked. Alternative: always show `AI integration review not run`, which warns
on planning changes where the review is not required and invites a full-worktree review before the
plan exists. Alternative: a neutral placeholder before the obligation, which adds a label for the
same fact. Chosen: match `integrationArchiveRefusal` and the due-row rule
(`packages/plugin-workflows/src/host/index.ts:10111-10127`, `:12052-12060`), so the card never claims an
obligation the engine does not enforce.

**D2 — Read the record explicitly and judge a standard PASS through the gate's shared coverage.** The
summary reads `.dsh/workflows/records/integration-review/<change>/integration.json`, validates its
rule, change, phase, and scope as `readSpecState` validates the whole-spec record, and for a standard
`PASS` calls `verifyIntegrationCoverage` (`packages/plugin-workflows/src/host/merge-authorization.ts`),
the same decision the archive gate and managed merge use: reviewer binding, the scoped worktree
digest when the record carries `scopeDigest` or the whole reviewed-input tree digest otherwise, a
verified clean automatic base update through `verifyCleanIntegrationCoverage`, and any outstanding
`review-required` conflict resolution through the merge state and `conflictObligationStatus`; after a
confirmed clean base update the current change-artifact digest must match the committed digest at the
resulting branch head and the current reviewed worktree must match that head, so a committed or
uncommitted self edit or plan edit makes the unit outdated. This worktree and digest comparison is
card-only: the shared `verifyIntegrationCoverage` check and the archive gate stay commit-bound and can
accept the same uncommitted edit. A `FINDINGS` or `ERROR` record keeps
the separate digest comparison (scoped `scopeDigest` when present, otherwise the full reviewed-input
tree digest) and the `reviewedRevisionError` committed-input check when it names `reviewedHead`, so a
current finding never misreads as outdated. Alternative: force the record evidence to verdict `PASS`
and reuse `verifyEvidence` for every verdict — rejected because `verifyEvidence` accepts only PASS
and a `FINDINGS` or `ERROR` record would misread as outdated. Alternative: compare only digests for
a PASS — rejected because it marks a gate-preserved clean base update outdated and ignores a new
conflict obligation on an unchanged HEAD. A record read distinguishes a confirmed absent path
(`workspaceFilePresence` returns `absent`, so the unit reads not run) from an unreadable or
oversized existing record (the unit is omitted, never reported as not run). The computation needs
the host git runner and the change's `tasks.md`; a failed computation marks the unit not current.
Repeated list reads are served by `WorkspaceReads`
(`packages/plugin-openspec/src/host/workspace-reads.ts`): a successful read is retained for the
current version of the observed OpenSpec artifacts without a timer, a write to those artifacts
advances that version or `fresh=1` bypasses the retained value, and identical reads already in flight
are joined; changing a reviewed source file or the merge state alone does not advance that version
in this change. Live liveness is polled separately every four seconds
(`packages/plugin-openspec/src/client/index.tsx:1163-1164`), so the settled summary has no TTL of its
own.

**D3 — Resolve the definition and its ownership in the host wiring.** The summary function receives
the installed `integration-review` definition's record evidence, or undefined, as an explicit
argument; the service closure in `packages/plugin-workflows/src/host/index.ts` resolves it with
`definitionsFor(workspace)`, `legacySignalState()`, and `resolveOwnership`, mirroring
`integrationArchiveRefusal`. A missing, foreign, or disabled definition passes undefined, so the unit
is omitted and a disabled review never reads as `not run`. Alternative: read the host's definition
maps inside `review-status.ts`, which would couple the read model to host-only state.

**D4 — The payload stays additive and optional.** `ChangeReviewSummary.integration` is optional and
nullable, shaped like `spec` (`verdict`, `current`, `at`, `findings`, `reviewer`, `model?`). A
malformed unit drops the field, never the row, and a client that predates the field ignores it.
Alternative: a separate service read for integration state, which adds a surface and another read for
one unit.

**D5 — Ordering and replacement.** The settled integration unit follows the settled whole-spec unit,
and a live integration entry replaces only its own unit, so the card never shows the same unit as both
live and settled. The client's existing live-first rule in `reviewUnits` carries this.

**D6 — Repair actions mirror the spec unit.** The warning and error states are buttons that fill the
composer with a request naming `definitionId: "integration-review"`; a passed unit is not a button.
At implementation, either four integration `RepairAction` values or one definition-carrying action
keeps `repairDraft` the only place that writes the command. A click never starts a run. Alternative:
a start route, which the engine does not expose and which the panel's composer-only contract avoids.

**D7 — Keep the live label.** The live whole-worktree review reads `AI code review · N`, the name the
2026-11-23 card design chose. The settled unit uses the requested `AI integration review` noun.
Renaming the live label to match would change the live requirement and its tests without serving this
request, so it stays a separate follow-up. The design accepts that the two labels name one unit in
different states.

## Risks / Trade-offs

- A cold list read on a large repository pays one scoped worktree digest per fully checked active
  change while the integration obligation exists → the shared versioned change-list read
  (`WorkspaceReads`, no TTL) and in-flight joining bound repeated reads, but a fresh list read still
  computes each digest. The measured cold-service cost is recorded in [Measurement](#measurement);
  its multi-second integration-path cost is an owner follow-up for a separate performance change,
  not a reason to add a cache here.
- A git failure makes the unit read `outdated` (`current: false`) instead of `passed` → the same
  disposition the gate takes; the button refreshes the review.
- A customized `integration-review` definition changes the record path or rule → the summary reads
  the installed definition, so custom evidence governs; a missing or foreign definition omits the
  unit.
- Two labels for one unit (D7) → documented; a follow-up may rename the live label.
- A retained change-list read can keep an older integration state until the observed OpenSpec
  artifacts change or `fresh=1` is requested, because the shared list cache does not watch reviewed
  source files or the merge state; a follow-up may add that invalidation.

## Measurement

Measured on 2026-12-14 at revision `705c5624c`, with `packages/plugin-workflows/lib/review-status.js`
built from the same source, on Node v24.18.1. A throwaway detached worktree had all 13 active
changes' `tasks.md` fully checked and each change carried an integration record with a `scopeDigest`,
so the integration path computed one scoped worktree digest per plan (all 13 summaries carried the
obligation and the record). Seven fresh Node processes per mode called `reviewSummary` for all 13
active changes with `defaultGit`, `integrationReviewEvidence` from the shipped definition, and
`currentSpecDigest`; the timer wrapped the 13 calls after module import. The OS file cache was warm,
so this is a cold service read, not a cold-disk measurement.

| Path | p50 | p95 (nearest-rank) | max |
| --- | --- | --- | --- |
| Integration option (13 full plans) | 19,193.9 ms | 32,575.1 ms | 32,575.1 ms |
| Baseline without integration option | 225.4 ms | 389.4 ms | 389.4 ms |

An attempted re-measurement on 2026-12-17 at revision `15e5cb007` did not produce a controlled
figure: the host stayed at 100% CPU with 9–20 concurrent `vitest` workers from other worktrees for
over 25 minutes, so the throwaway worktree (all 15 active changes' plans fully checked and 15
matching `scopeDigest` records) could not be timed without contention. The table above remains the
last controlled cold-service measurement (revision `705c5624c`).

## Migration Plan

Additive field with no migration. Rollback is a code revert; the engine and every client keep working
because the field is optional and a missing unit renders nothing.

## Open Questions

None.
