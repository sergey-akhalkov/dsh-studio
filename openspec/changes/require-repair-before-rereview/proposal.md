# Proposal

## Why

A settled `FINDINGS` or `ERROR` verdict at unchanged reviewed inputs can still trigger another paid review round: the turn-close gate treats the unit as due, points the agent at `workflows start`, and an ordinary explicit start bypasses the scheduler's stored-verdict guard. This creates repeated reviews without repairs and wastes reviewer tokens and execution capacity.

## What Changes

- Derive each review unit's disposition from existing authoritative evidence and live coverage: `approved`, `live`, `needs_repair`, `review_error`, or `due`.
- Suppress ordinary review dispatch for unchanged inputs carrying a current `FINDINGS` or terminal published `ERROR` across model starts, managed starts, batch starts, recovery, and cross-session paths. Terminal records include `invalid-output` and confirmed `CYBER_POLICY` permission refusals. Nonterminal transport, start, and discarded-input `ERROR` records keep their existing retry policy. Changed inputs or coverage restore ordinary eligibility; direct owner authorization permits one exceptional unchanged round for `FINDINGS` or `invalid-output`, while a confirmed `CYBER_POLICY` refusal retains its existing operator-confirmed recovery path.
- Permit a repair handoff close when the only outstanding review obligations are live reviews or current `FINDINGS` units in `needs_repair`. The close grants no approval, preserves the findings, records no `VIOLATION`, and issues no fresh-review steering.
- Keep uncovered units and terminal published `ERROR` diagnostics subject to their existing bounded close handling.
- Add an optional `requestOwnerOverride` flag to `workflows start` for one explicitly selected review unit. The host asks the owner directly and binds the one-use confirmation to the exact workspace, unit, coverage, digest, and settlement publication.
- Preserve the prior blocking `FINDINGS` or terminal `ERROR` when an owner-authorized exceptional round ends without a new verdict; a failed attempt never clears findings or opens another ordinary round.
- Make repair guidance consistent across settlement, status, recovery, close, and readiness surfaces: repair reproduced P0s and blocking conformance gaps, including P1 conformance gaps, defer only non-blocking P1 observations locally, and re-review after reviewed inputs change. Remove ordinary fresh-round commands as an alternative to repair.
- Make an all-suppressed batch `workflows start` result actionable: state that zero reviews started, direct repair of current `FINDINGS` and the applicable operator or owner-authorized recovery for terminal `ERROR`, and never recommend retrying close or an ordinary unchanged re-review. A terminal `ERROR` keeps its approval boundary; guidance does not convert it into `PASS` or a routinized retry.

Review severity, P0 acceptance, reviewer eligibility, engine round eligibility, approval records, archive rules, integration readiness, and managed merge authorization remain unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: review disposition and unchanged-input suppression, owner-authorized unchanged re-review, repair-handoff turn close, and consistent repair-first review guidance.
- `review-approval`: failed exceptional publication rolls back partial approvals and preserves the prior blocking local record instead of replacing it with `ERROR`. Rollback remains pending while the Git index contains an approval from the interrupted publication, even after the working file is restored from the index. Recovery and audit never modify the index automatically.

## Impact

- `@dsh-studio/plugin-workflows`: review scheduler and pre-activation guard, host admission and recovery paths, the task-review close gate, review persistence/read reconciliation, model tool start schema, direct owner confirmation, status/gate diagnostics, and related tests.
- `@dsh-studio/plugin-workflows`: approval publication rollback and managed-merge refusal diagnostics share the same review disposition rules.
- `@dsh-studio/plugin-openspec` and archive authorization: manual archive completes pending publication rollback before moving a change and remains blocked while the Git index contains an approval from that interrupted publication; release rollback completes recovery before an older version reads approvals.
- `docs/workflows.md` and any normative review-gate documentation describing fresh-round remedies or turn-close handling.
- No new dependency, portable approval format, approval record type, or review verdict is introduced. The change adds one local durable exclusive-publication rollback journal (`.dsh/workflows/pending-publications.json`): it is written before an owner-authorized exceptional round's first portable approval write, persists until that round's local verdict record commits or recovery completes rollback. Rollback cannot complete while the Git index contains an approval from that interrupted publication, even when the working file has already been removed or restored; recovery retains the corresponding journal entry without modifying the index. The journal must have no pending rollback left (journal absent or empty) after recovery under the new version before downgrading because older bundles cannot read it.
- `add-change-lead-orchestration` and Change Lead ownership remain outside this change.
