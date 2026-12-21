# Design

## Context

See `proposal.md` for the motivation. The review engine already stores digest-bound verdict records and can reuse a matching `PASS` or settled non-`PASS` round in the scheduler. The gap is that an explicit `workflows start` is treated as authorization to re-review even when the inputs did not change, while the turn-close gate treats a settled `FINDINGS` unit as still due and can name that same start as a remedy. The close gate also has no non-approval outcome for a reviewed unit that needs repair, so the agent is steered back to review instead of being allowed to repair or hand off the turn.

The approved behavior is a digest guard with one exceptional owner-authorized unchanged round. Engine eligibility stays uncapped; only the existing requirements for approval are preserved.

## Goals / Non-Goals

**Goals:**

- Make unchanged inputs carrying a current `FINDINGS` or terminal published `ERROR` ineligible for every ordinary review-dispatch path until inputs change or the owner authorizes one exception.
- Let a `FINDINGS` unit close as a repair handoff without granting approval or hiding its findings.
- Keep `PASS` as the sole approval and archive/merge boundary while preserving bounded retries for verdict-less transport attempts.
- Reuse the existing review records, digest calculations, scheduler admission lock, host question service, and review-close gate.

**Non-Goals:**

- No fixed cap on review rounds and no new portable record type or review verdict. The only new durable state is the local exclusive-publication rollback journal (`.dsh/workflows/pending-publications.json`) described in D4: it records the portable approvals one unfinished exceptional publication may create or replace, lives only until that publication's local verdict commit or completed rollback, and is not portable review evidence.
- No automatic determination that a changed digest fixed the findings or that P1 observations are accepted.
- No change to reviewer prompts' severity rubric, reviewer selection, Change Lead ownership, or approval/merge rules.
- No blanket configuration switch or persistent override token that disables the guard.

## Decisions

### D1. Derive review disposition instead of persisting a new lifecycle

Compute one internal disposition from the authoritative settlement, the unit's current identity and freshness binding, and live coverage:

| Disposition | Meaning | Ordinary dispatch |
| --- | --- | --- |
| `approved` | Existing evidence contract accepts the matching `PASS` | Reuse; zero activations |
| `live` | Authenticated live admission, reviewer, or covering wait owns the unit | Reuse coverage; zero activations |
| `needs_repair` | Current `FINDINGS` matches the unit and no reviewer is live | Suppress; return stored result |
| `review_error` | Current terminal published `ERROR` (`isTerminalReviewError`, such as `invalid-output`) matches the unit | Suppress ordinary unchanged round |
| `due` | No approval, live coverage, or applicable settled hold covers the unit | Existing admission rules |

The stored verdict remains `PASS`, `FINDINGS`, or `ERROR`; a pending or blocked run without a live executor is not live coverage. A nonterminal transport, start, or discarded-input `ERROR` does not produce `review_error` suppression; it retains the existing retry policy unless a prior blocking settlement is preserved by an exceptional round. Resolve selectors under `Explicit task review selection` and `Lane review unit`: an explicit task id for the sole checked task of a resolvable section resolves to that section unit, while an explicit task id in a multi-task section with no current section settlement is the independent task-scoped unit allowed by `Lane review unit`, covering only that task; a section selection still covers every checked task of the section. Any selector naming a task in a section with a current section settlement MUST consult the section unit's authoritative record and cannot bypass section `FINDINGS` or terminal `ERROR` by reading only a per-task path. When a single-task section has no authoritative section record yet, resolution MUST also consult an existing current task-scoped record for that task using its original taskId and binding; an upgrade with a current task `FINDINGS` or terminal `ERROR` therefore stays suppressed for explicit, implicit, and automatic starts. The same disposition function is used by start admission, the pre-activation scheduler check, turn close, status, recovery, and readiness so no entry point can bypass another.

**Alternative considered:** Persist a new `needs_repair` run state. Rejected because it creates a second durable lifecycle that can drift from the authoritative verdict record; deriving from evidence keeps cancellation, restart, and cross-session cases correct.

### D2. Apply the guard at admission and immediately before activation

Treat `explicitReview` as selection intent only, not as owner authorization. Before reserving or activating an ordinary round, re-evaluate the current prepared inputs and authoritative record. A matching current `FINDINGS` or terminal published `ERROR` returns the stored result with zero provider activation. A matching `PASS` still reuses the approval. Changed applicable binding — `scopeDigest` when the recorded review carries one, otherwise the full reviewed digest — checked-task set, task text, or required integration conflict revision restores `due` for an unresolved non-`PASS` unit; unrelated writes outside a scoped binding change only the full snapshot evidence digest and do not make the unit due. A source change after `FINDINGS` restores eligibility for that section, while the same source change after a historical accepted task or section `PASS` does not make that approval due. When a task selector or no-selector start resolves to a section unit with one checked task, the settlement and digest calculations use the section unit's authoritative record, so both selectors have the same suppression behavior.

The same guard applies to model starts, managed explicit starts, batch starts, recovery/adoption, unconsumed explicit retries, and concurrent starts. The final check runs after queued preparation and under the existing admission synchronization, before provider activation, so a record published during admission cannot be overwritten or duplicated. Bounded retries of an unfinished attempt that published no verdict, and discarded-input/stale-record handling, remain unchanged. Historical task `PASS` approvals retain their existing validity. Two explicit task selections in a multi-task section with no section verdict remain independent task-scoped units; once a section verdict exists, any task selector in that section consults the section's binding and cannot start a partial review that bypasses it. For a single-task section upgraded from an existing task-scoped record, the pre-section record remains authoritative at its original binding until replaced by a new section verdict.

**Alternative considered:** Change only the gate message or reject only model calls. Rejected because direct, managed, recovery, and concurrent starts would still dispatch unchanged reviews and the guard would be advisory rather than an invariant.

### D3. Separate repair handoff from approval at turn close

Extend the logical review-close input to carry `needsRepair` separately from `uncovered` and `live`. A current `needs_repair` unit releases its own review refusal: if all outstanding review units are live or awaiting repair, allow the close without approval, `VIOLATION`, fresh-start steering, or a claim of live coverage. Preserve findings and open obligations for the next turn.

Do not let the generic missing-portable-approval completion message recreate a review-start refusal for the same current `needs_repair` unit. Uncovered units still refuse with their actionable start; a terminal published `ERROR` retains its diagnostic and bounded handling without dispatching an unchanged ordinary round; independent checkpoint, verification, intake, and other obligations still apply. Archive, integration readiness, completion coverage, and managed merge still require their current `PASS` evidence.

**Alternative considered:** Make `FINDINGS` satisfy the review obligation. Rejected because it would weaken approval; `needs_repair` releases only the turn-close steering, not the approval boundary.

### D4. Make unchanged re-review a one-use host-mediated owner exception

Add optional `requestOwnerOverride` to `workflows start`. It is valid only for one explicit review unit and one review definition; reject it on batch starts, other actions, non-review definitions, and ambiguous selectors. When a matching non-`PASS` settlement suppresses the start, the host asks the owner directly through the existing question service, naming the unit, verdict, and unchanged digest. The model cannot supply the answer through tool arguments.

Bind the one-use authorization to host-resolved workspace, change, rule, phase, unit identity, covered task ids, digest, optional scope digest, and the authoritative settlement fingerprint. Revalidate live coverage, stop state, binding, and settlement under the existing admission synchronization before consumption and again before activation. Denial, timeout, unavailable question service, changed binding/settlement, restart loss, or replay activates nothing. A matching `PASS` or live review takes precedence; an override never creates approval or readiness.

The authorization covers one attempt and its bounded transport retries inside that round. It never replaces the prior blocking settlement: if the round ends without a new verdict (exhausted retries, discarded input, host restart, cancellation, disabled queue, or reviewed-input change with restored content), the prior `FINDINGS` or terminal `ERROR` remains authoritative and continues to suppress ordinary dispatch. Keep the failed attempt's diagnostic on the run instead of overwriting the unit's blocking record; a further unchanged attempt requires a new direct owner confirmation.

Publication of an exceptional round is recoverable across a crash. Before its first portable approval write, reuse the existing publication transaction to persist durable rollback data for every file the attempt may create or replace; if that durable write fails, no portable approval may be created or replaced, the prior record stays intact, and the failure stays on the run. Exceptional publication also refuses before the first portable write unless the repository's pre-commit staged-approval guard is selected and verifiable; a fresh clone without the hook is refused with the installation remedy instead of risking an unchecked commit. The new local verdict record commit is the commit point. A restart or failed publication before that commit restores prior bytes only for destinations still owned by that attempt's rollback record, removes only files created by the attempt that still belong to it, preserves a newer successor approval instead of overwriting it, and defers restoration when a destination is unreadable (while still blocking completion coverage, integration readiness, and managed merge). The prior blocking record and attempt diagnostic stay on the run throughout. The active-change audit (`reviews:check --change`) reads the same durable pending-rollback data and excludes affected approvals until commit or rollback completes; archived audits retain the portable-record contract. The staged audit (`reviews:check --staged` / pre-commit hook) refuses staging or committing an active or newly indexed archived change's portable approval covered by a pending rollback, maps an archived path to its change for that check, and requires each added or modified approval in the index to match the currently accepted approval bytes on disk; a missing or mismatched on-disk approval (including a stale staged blob left after rollback) is refused without changing the index. Thus an unfinished approval cannot be transferred through a branch to another worktree; a missing journal means no pending rollback, while an unreadable or malformed journal fails closed and withholds affected approvals everywhere. If the commit succeeds, the new verdict and its approvals become authoritative under existing rules.

Manual archive authorization is not an approval transaction bypass: before moving an active change directory to archive, the archive path completes any pending exceptional-publication rollback for that change under the current version. The owner's authorization to archive a change without task approvals otherwise remains unchanged. Because an older bundle cannot read the new pending-rollback data, migrating down requires completing recovery under this version and verifying that no pending rollback remains before the older version reads portable approvals.

**Alternative considered:** Let any `workflows start` be an owner exception. Rejected because the turn-close gate itself suggests starts and agents call the tool routinely; that is the loop being removed. A non-interactive gate cannot provide direct owner consent.

### D5. Keep repair-first guidance consistent across every presentation

Use the existing repair guidance and verdict record facts at initial publication, stored/queued settlement, scheduler reconciliation, recovery, status, turn close, integration readiness, managed-merge authorization refusal, and the OpenSpec panel's status drafts. Include unit, verdict, digest, record path, finding counts, and applicable failure/concentration details. Direct the lead to repair reproduced P0s and retain P1 observations for local deferral; require changed reviewed inputs before ordinary re-review. Never print an ordinary fresh-round command as an equal alternative to repair, including `authorizeMerge` refusals for a current integration `FINDINGS` and OpenSpec panel drafts for terminal unchanged `ERROR` (transport retries remain available); for `FINDINGS`, distinguish P0 repair from P1 deferral in the panel draft. Keep the owner exception discoverable only as a separate host-mediated action. Preserve historical P1-only `FINDINGS` as unapproved `needs_repair`, never converting them to `PASS`.

**Alternative considered:** Leave messages unchanged and enforce only in code. Rejected because gate and settlement messages steer the model's next action and were the direct trigger for the repeated rounds.

## Risks / Trade-offs

| Risk | Mitigation |
| --- | --- |
| A changed digest does not prove a finding was fixed | Digest only restores eligibility; reviewers still verify and P0 acceptance is unchanged |
| Owner override could be requested casually | Host confirmation explains cost/no-approval, binds one exact unit and publication, and is one-use |
| Confirmation becomes stale while queued | Revalidate under admission synchronization and before activation; fail closed on changes |
| Unrelated writes block valid review | Reuse existing scoped digest and coverage calculations; only the applicable binding matters |
| Old runs or records lack new fields | Dispositions derive from existing records; no data migration and old verdicts remain authoritative |
| Cancelling a run erases repair state | Derive `needs_repair` from the published record, not from run liveness; cancellation preserves the settlement |
| A retryable transport failure is frozen like a published verdict | Keep unfinished-attempt retry classification separate from published `ERROR`; only current `FINDINGS` and terminal `ERROR` suppress ordinary starts |
| A failed owner-authorized round erases the blocking findings | Preserve the prior settlement across exhausted retries, restart, cancellation, or discarded input; keep failure diagnostics on the run and require fresh confirmation for another try |
| Mixed live, repair, and uncovered units confuse close | Evaluate each disposition independently; unsafe uncovered or independent obligations still refuse |

## Risk posture

The trust boundary is the model tool interface versus the direct owner question service. Model-generated arguments, prior confirmations, run context, and another session's records are untrusted for authorizing an exceptional unchanged round; only a direct affirmative answer bound by the host to one explicit unit and its current settlement publication can authorize one use. Revalidate under the existing admission synchronization and again before activation. Denied, timed-out, unavailable, stale, replayed, stopped, or concurrently superseded confirmations activate nothing.

Activating a reviewer for an unchanged current `FINDINGS` or terminal `ERROR` settlement without valid owner authorization is a security/gate bypass. Converting a non-`PASS` record into approval, losing or corrupting a persisted verdict, replacing or clearing a prior blocking settlement when an owner-authorized round fails without a verdict, leaving portable approvals from an unfinished exceptional publication visible before rollback completes (including through manual archive, commit transfer to another worktree, a missing/unverifiable commit guard, or a pre-transaction downgrade), treating an unreadable rollback journal as empty, approving completion/archive/merge from `needs_repair`, or suppressing a legitimately eligible nonterminal transport retry (when no prior blocking settlement is preserved) is a P0 failure. A suppressed batch unit missing from the bounded report or a missing regression is P1 unless it causes one of those failures. The repair-round budget for additional P1-only fixes is zero; defer P1 observations beyond the approved scope.

## Migration Plan

1. Implement the derived disposition and guard in the existing review scheduler, admission, recovery, and close paths; no migration of existing review records or approvals is required. The only new durable state is the local exclusive-publication rollback journal (`.dsh/workflows/pending-publications.json`), written before an owner-authorized exceptional round's first portable approval write and cleared when that round's local verdict record commits or its rollback completes.
2. Update tool schema, diagnostics, guidance, and unified host question integration; existing review records and approvals remain readable and valid.
3. Add regression coverage for unchanged `FINDINGS`/`ERROR`, changed inputs, mixed close, owner confirmation, concurrency, cancellation, and regression of prior `PASS` behavior.
4. Update operating documentation and run strict OpenSpec validation, targeted tests, and the repository integration gate.
5. Roll back only after completing recovery of pending exceptional publications under the current version and verifying that no pending rollback remains (the local exclusive-publication rollback journal has no entries or is absent); then downgrade the setup bundle. Because an older bundle cannot read the journal's pending-rollback data, downgrading with an unfinished entry can expose partial portable approvals. The portable approval format, record type, profile switches, and review verdict types are unchanged.
