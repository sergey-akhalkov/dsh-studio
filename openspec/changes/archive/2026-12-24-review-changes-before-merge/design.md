## Context

The required integration review already exists. Its current trigger and evidence explain why
it can run too early and why its verdict does not establish permission to merge.

| Current behavior | Implementation |
| --- | --- |
| The shipped integration definition evaluates `session.involved && session.completed` at turn close. Its review is whole-scope, uses `current-worktree` evidence, and blocks turn close. | `packages/plugin-workflows/assets/definitions/integration-review.json` |
| Completion means a non-empty task list with every task checked. | `packages/plugin-workflows/src/host/condition.ts:418` |
| Scoped evidence compares the change artifacts and owned paths. Older records compare the full reviewed-input tree. | `packages/plugin-workflows/src/host/evidence.ts:963-977` |
| Whole-change ownership is the union of the task headings' owned paths. | `packages/plugin-workflows/src/host/tasks.ts:530-556` |
| The agent archive checks integration evidence for a complete, non-empty plan. | `packages/plugin-workflows/src/host/index.ts:9472-9502` and `gates.ts:1076-1082` |
| Human archive authorization verifies adoption evidence independently. | `packages/plugin-workflows/src/host/archive-authorization.ts:70-93` |
| Snapshot creation rejects an index with unresolved entries. | `packages/plugin-workflows/src/host/review-snapshot.ts:1014-1018` |
| The focused integration path currently requires a moved digest and a complete bounded comparison. | `packages/plugin-workflows/src/host/review.ts:2594-2642` |
| The backlog monitor requests integration after H1, aborts a conflicting update, and requests integration again after both changed and unchanged base updates. | `packages/plugin-backlog/src/host/monitor.ts:485-504,1256-1268,1275-1295,1322-1335` |

Task approvals travel with their lane branches under `openspec/changes/<change>/reviews/`.
Integration records remain under Git-ignored `.dsh/workflows/records/`. The checkout that
receives a merged branch therefore has the task approvals but does not inherit the integration
record.

The existing archive operation moves the change out of the active directory and synchronizes
its delta specs. Backlog automation records the approved implementation head H1 and the archive
commit H2 separately. A merge gate must recognize that transition without accepting arbitrary
edits made between the two heads.

The proposal describes the motivation. The interface draft records `mockup: none`.

## Goals / Non-Goals

### Goals

- Review one fully assembled OpenSpec change in its own branch and worktree before integration.
- Start the first full integration round only after every prerequisite has settled successfully.
- Let independent changes complete integration reviews concurrently.
- Preserve current review evidence through verified clean merges and archive transitions.
- Make the fact of conflict resolution an independent, durable reason for another review.
- Keep implementation edits subject to the existing review freshness rules.
- Authorize the exact branch and base pair immediately before a managed merge.
- Apply the same decisions to the lead agent and backlog implementation automation.

### Non-Goals

- A new reviewer provider, queue, concurrency setting, or review severity policy.
- Changes to task approval publication, reviewer identity binding, historical exceptions, or
  the owner's archive override.
- A Git-committed integration attestation or transfer of local records between worktrees.
- A mandatory GitHub PR status, branch protection configuration, or interception of Git
  operations performed outside the engine.
- An automatic conflict-resolution algorithm, force-push, or destructive worktree cleanup.
- New UI controls, a new archive command, or changes to the approval audit CLI.

## Decisions

### D1. Assemble and review one change in its own worktree

The lead creates or selects a change branch and its dedicated worktree. Lane workers continue
to review their sections where they implement them. They commit their portable task approvals
and deliver their lane heads to the change branch.

The lead merges every dispatched lane into the change branch before integration review. Retain
the delivered lane head identities in the change's existing workflow or checkpoint handoff
state until assembly is verified. For each dispatched lane, establish that its delivered head
is included in the assembled branch using Git ancestry. A lane implemented directly by the
lead needs no separate merge. A missing handoff for a dispatched lane is unresolved work.

A released worker reservation alone cannot prove that a lane merged. An active write reservation
for the change whose handoff record is missing still names an unresolved dispatched lane. Reuse
the lane identities from `lanes.ts`, the existing assignment and checkpoint state, and the
backlog dispatch results.
Do not infer completion from an absent worktree or an arbitrary branch-name search.

The integration review, archive, preparation of the merge, and authorization all use the same
canonical change workspace. The target checkout receives the finished change. The lead never
copies `.dsh` records into it.

This keeps the current local evidence model and avoids introducing a second approval format,
a new signing authority, or a repository-wide review lock.

### D2. Share one explicit readiness decision

Add a small host readiness evaluator in `packages/plugin-workflows/src/host/integration-readiness.ts`.
Its result distinguishes ready, a known unmet prerequisite, and evidence that could not be
verified. Both refusal cases carry a bounded diagnostic and the next applicable action.

Evaluate the following conditions against the same change and assembled revision.

1. The change is active in its own worktree and has a readable, non-empty numbered plan.
2. Every numbered task is checked. An unparseable checked line fails coverage.
3. Every checked task has a matching portable task-review `PASS` committed in the assembled
   branch, using the existing task rule, task identity, provider, and model checks.
4. No relevant task or section review is starting, live, or waiting on a live covering review.
   A current unsuccessful required review cannot be hidden behind an earlier approval.
5. The current whole-spec `PASS` matches the normalized plan digest.
6. All dispatched lane handoffs are included in the change branch.
7. Git reports no unmerged entries and any outstanding conflict has reached a completed,
   reviewable resolution.

A committed approval delivered by a settled lane is sufficient evidence of that task's PASS.
The receiving worktree does not need the lane's local review file. Consult the existing live
review and handoff information before accepting the assembled coverage.

Reuse `tasks.ts`, `evidence.ts`, `review-status.ts`, Git helpers, and the existing review
scheduler's liveness information. Read committed approvals against the candidate commit,
including their contents, so an uncommitted replacement cannot approve the candidate.

Expose a dedicated readiness value to the shipped integration condition through `condition.ts`
and `condition-schema.ts`. Keep the existing meaning of `session.completed` for other
definitions. The shipped trigger retains `session.involved` and uses integration readiness
instead of treating checkbox completion as sufficient.

Use the same evaluator from the explicit start path, automatic dispatch, due-row reconciliation,
restart adoption, integration status, agent archive decision, and the backlog review-status
service. Recheck readiness when admitting a reviewer so an earlier panel or scan result cannot
authorize a premature start.

Keep three decisions separate.

- **Readiness** determines whether a review can start.
- **Coverage** determines whether a current verdict already satisfies the review obligation.
- **Authorization** determines whether the exact proposed merge may execute.

The archive requirement still begins with a complete, non-empty plan. A failed readiness check
cannot remove that requirement. Existing intake, receipt, required-step, task approval, and
whole-spec checks remain in force. `archive-authorization.ts` retains the human override.

With `reviewAutostart: false`, the shipped setup exposes the eligible unit and explicit start
without launching a reviewer. With autostart enabled, existing admission and deduplication
start one round per eligible obligation. An unmet prerequisite produces no premature
integration run.

### D3. Preserve concurrency across changes

Reuse the existing review scheduler, provider threads, and workspace-specific run stores.
A change's exit round waits for its own lane and task prerequisites. Another change's reviews,
archive, or merge do not participate in that decision.

Keep the existing per-unit thread serialization and duplicate-start behavior. Include the
outstanding conflict identity when comparing live, settled, and resumable integration coverage.
Two observations of one resolution share a run. A later resolution cannot be covered by an
earlier run with identical content.

No new queue, admission timeout, or global lock is needed. A short critical section for one
change's local merge state does not span reviewer execution or another change's worktree.

### D4. Keep integration evidence local and bind it to the reviewed revision

Extend the existing record at
`.dsh/workflows/records/integration-review/<change>/integration.json` with optional fields.

| Field | Meaning |
| --- | --- |
| `reviewedHead` | The branch commit associated with the frozen reviewed inputs. |
| `baseRef` | The target reference associated with the integration attempt, when known. |
| `baseHead` | The resolved target commit associated with that attempt, when known. |
| `resolutionRevision` | The completed resolution revision covered by a post-conflict review, bound to the outstanding conflict identity. |

Continue recording `reviewedTree`, the review digest, optional `scopeDigest`, verdict, reviewer
identity, and prior findings through the existing review executor. Capture the reviewed revision
with the snapshot. Never populate it from a later branch head at publication time.

Use the current scoped comparison from `evidence.ts` and `reviewOwnedPaths` in `tasks.ts`.
Older records without `scopeDigest` retain the full reviewed-input comparison. A candidate
commit must actually contain the reviewed implementation. A passing worktree comparison alone
cannot authorize a different committed tree.

The managed merge additionally checks the transition from the reviewed revision to the
candidate. An implementation edit introduced by the change branch requires renewed review,
including an edit smuggled into an otherwise administrative commit. Unknown differences
cannot be classified as clean merely because their paths fall outside the owned globs.

A record missing the new optional fields remains readable for its existing evidence consumers.
For a managed merge, accept historical evidence only when its reviewed inputs and revision
can be established unambiguously. Otherwise request a fresh review. Never invent a reviewed
head or conflict coverage during migration.

### D5. Verify clean transitions without widening approval

A clean change-to-target merge requires no modification of the reviewed branch. Compute its
mergeability against the pinned pair and verify the current reviewed implementation before
authorization.

For a base update, capture the pre-update change head and the exact base head. Use Git's
automatic merge result for those commits as the expected tree. A non-mutating merge-tree
comparison can establish the expected result before updating the branch. Verify the resulting
commit's parents and tree against that result. A no-op keeps the original evidence.

For an archive, capture the reviewed active change and pre-archive head. Verify the committed
transition against the standard archive move, unchanged change artifacts and approvals, and
the exact spec synchronization derived from the reviewed deltas. Verify that every other
implementation input is unchanged. Record the verified H1-to-H2 relationship through the
existing archive handoff and commit identities.

A clean base update or implementation commit after H2 invalidates the standing H1 archive authorization. Keep H2 immutable, record no new successor, and restore the active change for fresh owner approval. A verified clean automatic archive, clean base update, and unarchive chain that introduces no implementation or plan edit preserves the standing integration PASS and starts no additional integration round; an implementation edit or conflict resolution still requires fresh integration review and approval.

Reconstruct the verified transitions from their pinned Git commits when the gate needs to
compare the current candidate with the reviewed inputs. Compare the reviewed contribution
before each transition and the exact expected result afterwards. Never rewrite the reviewer's
verdict to claim that the reviewer examined a later tree.

This permits clean base changes to unrelated or overlapping paths when Git's exact automatic
result accounts for the difference. It rejects extra edits, an unexpected merge parent,
unverifiable archive changes, and an implementation commit added after the PASS. A clean Git
result is insufficient to forgive any earlier outstanding conflict obligation.

### D6. Persist conflict state before the managed merge can advance

Add a workspace-local companion record at
`.dsh/workflows/records/integration-review/<change>/merge.json`.

Its version-one shape is
`{ version: 1, baseRef, baseHead, branchHead, state: "ready" | "review-required", conflictAt? }`.

The record identifies one managed integration attempt. `ready` describes the absence of an
outstanding conflict obligation. It grants no merge permission by itself.

Resolve and inspect the exact pair before changing a branch. Persist the attempt atomically
before executing a mutating merge. When the comparison reports a conflict, persist
`review-required` with the attempted heads and a distinct conflict identity in `conflictAt`.
If an actual merge encounters an unexpected conflict, persist the obligation before aborting
that attempt. Verify that the abort restored the original branch head. An abort failure or an
uncertain attempt state refuses further integration and reports the recovery required.

#### Conflict identity and recovery ownership

A confirmed conflict from the current attempt replaces any established conflict identity in
`conflictAt`, including when an earlier covering PASS is already published but its marker has not
yet been cleared. Only a failed attempt with no confirmed conflict retains the previous conflict
identity. A confirmed conflict is either the pre-merge comparison or a failed actual merge whose
worktree still has unresolved entries (or an unreadable index) for this attempt.

Recovery may abort only the attempt it just started. Before mutating, the attempt verified that
the worktree had no pending merge and pinned its base head; after a failed merge, the current
`MERGE_HEAD` must be readable and equal that pinned base head. The conflict obligation is durable
before the abort, and the abort must restore the original branch head. A `MERGE_HEAD` that belongs
to another merge, cannot be read, or cannot otherwise be confirmed as this attempt is never
aborted: leave the worktree, index, `MERGE_HEAD`, and branch untouched, and record a blocking
`review-required` recovery obligation tied to the attempted heads (retaining a prior conflict
identity when one was established). Further managed merges and base updates refuse until the
foreign or unreadable merge state is externally reconciled. A stale PASS covering an older
conflict identity cannot clear a newer confirmed conflict.

Use the existing host atomic-write conventions and serialize competing updates for the same
workspace and change. A write failure prevents a merge from proceeding. Never overwrite an
outstanding obligation with `ready` simply because another check is clean.

Resolve the conflict by incorporating the recorded base into the change branch. Require a
completed resolution commit that covers the attempted branch and base, an index without
unmerged entries, and a readable current tree. An abort alone cannot qualify as a resolution.
If a later base supersedes the recorded one, establish that it includes the recorded base.

Capture the conflict identity and resolved revision with the review run. Bind
`resolutionRevision` to both the resolved commit and that conflict identity. A readable
representation is `{ head, conflictAt }`. Compare the stored identity for equality rather
than relying on clock ordering.

At settlement, publish the current integration PASS first. Clear `review-required` only after
rechecking that the obligation still names the captured conflict, the resolved revision is
covered, and the reviewed inputs are current. A later conflict wins over an older settlement.
After a restart, reconcile a published covering PASS with an uncleared marker using the same
checks. An incomplete or unverifiable transition remains blocked.

| Event | Result |
| --- | --- |
| First verified clean attempt | `ready`, subject to current evidence and final authorization |
| Base moves before execution | Refuse that attempt and recheck the new pair |
| Automatic merge conflicts | `review-required`, original branch unchanged |
| Abort, restart, resume, or clean retry | Preserve `review-required` |
| Resolution committed | Keep `review-required` and make the new review eligible |
| Resolution review fails or becomes stale | Keep `review-required` |
| Current PASS covers the latest resolution | `ready` |
| Confirmed new conflict replaces a prior identity | `review-required` with the new pair; the prior PASS does not clear it |
| Foreign or unreadable `MERGE_HEAD` | Worktree untouched, blocking recovery obligation recorded, further merges refused |
| Later implementation edit | Stale integration evidence, independent of the conflict state |

A missing companion record before the first managed attempt is a valid initial condition.
Malformed, foreign, or unexpectedly missing state for an established attempt fails closed.
Keep both files Git-ignored and preserve the existing review and run history.

### D7. Reuse focused integration review after a conflict

The first exit round is full. For a subsequent eligible round, reuse the existing comparison,
finding inventory, prompt, and verdict validation in `review.ts`.

Extend the eligibility check that currently rejects an equal prior digest. Permit an equal
digest only when a distinct outstanding conflict resolution requires a fresh verdict. Retain
the existing same-plan and authoritative-record checks.

A focused comparison requires all of the following.

- The latest authoritative record is a valid integration `PASS` or `FINDINGS` for the same
  change and frozen plan.
- Both frozen trees are available and the prior digest is reproducible.
- The complete comparison is readable, non-binary, and untruncated.
- The comparison contains at most 200 paths, 400 patch lines, and 32 KiB.

Include both tree IDs, every changed path, the complete patch, the current digest, the complete
prior inventory, and the recorded reason for the conflict review. A verified empty comparison
still requires a new reviewer decision. The reviewer can inspect the resolved revision and
the merge context even when the owned content is identical.

Use the ordinary full prompt when a baseline is unavailable, the plan changed, the comparison
is unsafe or out of bounds, or a live-worktree fallback cannot prove the comparison. Preserve
the hard inventory limit and its existing `ERROR` behavior.

A focused PASS must confirm every prior finding ID, close every prior P0, contain no new P0, and include a complete conformance table whose every prior requirement is met with no confirmed scenario violation or gap. Only non-blocking P1 observations with no conformance violation are permitted and recorded without requiring another integration round; a confirmed scenario violation remains FINDINGS regardless of severity, and a missing or invalid prior conformance table requires a full round. The same authoritative severity validation applies across intermediate findings, so an attempted downgrade cannot supply a baseline for a later PASS. Both full and focused rounds use the same integration unit and reviewer thread. Only the new current verdict can cover the resolution.

### D8. Authorize the exact merge immediately before execution

Provide `workflowsMergeGate` alongside the existing workflow host services in `index.ts`.
Implement the decision in `packages/plugin-workflows/src/host/merge-authorization.ts`.

The service contract is
`workflowsMergeGate.authorize({ workspace, change, branch, base })`.

It returns `{ ok: true }` or `{ ok: false, reason }`. A successful response is valid only for
the immediately following managed operation against the checked pair. It is never a reusable
receipt or a portable permission.

The caller supplies the canonical change workspace, the validated change name, the source
branch, and the target reference. The managed attempt holds the expected source and target
commit IDs established during merge preparation.

Perform the following checks before execution.

1. Resolve the originating workspace and validate the change, branch, base, and recorded
   attempt. Reject an unavailable or ambiguous mapping.
2. Read the authoritative integration record and require the expected definition, change,
   scope, phase, reviewer evidence, and `PASS`.
3. Verify task and whole-spec prerequisites, the committed reviewed implementation, and any
   permitted clean or archive transitions. An archived candidate uses its verified archive
   handoff and archived artifacts without recreating the active change.
4. Reject unresolved Git entries or a conflict without a current covering resolution PASS.
5. Verify that the proposed pair can merge automatically.
6. Re-read both authoritative heads immediately before executing the merge. Require both to
   equal the checked pair. Reject a changed branch or base and discard the decision.

Wire the lead's managed merge through the workflows tool and host pre-execution path. Reuse
the bounded command parsing and refusal patterns in `command-parse.ts`, `gates.ts`, and
`index.ts`. Distinguish a lane merge into the change branch, a base update into that branch,
and the final change-to-target merge. Only the last operation consumes final authorization.
A command that names a managed integration but cannot be parsed safely is refused.

Keep preparation, authorization, and execution in the same managed operation. Execute against
pinned commit identities where Git supports them and use expected-old-head checks for target
updates. Never modify a checked-out target behind its worktree.

For a remote implementation PR, re-read the live source and base commit IDs immediately before
the merge request and retain the existing head-match guard. A local tracking reference or
earlier scan is insufficient. The engine guarantees its final pre-execution check. It cannot
provide an atomic server-side base comparison through a remote interface that accepts only
an expected PR head.

Denials use the archive refusal's bounded diagnostic style.

| Failure | Remedy |
| --- | --- |
| Missing or stale integration PASS | Name the branch and `workflows(action: "start", definitionId: "integration-review", change: "<change>")` |
| Outstanding conflict | Identify the attempted branches and require a PASS covering their resolved revision |
| Branch or base moved | Recheck the live pair and retry the managed merge |
| Missing reference, unreadable state, foreign evidence, or unsafe command | Refuse before execution and identify the evidence or command that needs repair |

The existing start and status commands retain their shapes. The status run line includes
`ready` or `review-required`. No new approval audit command or archive flag is introduced.

### D9. Use the same gate in backlog automation

Extend the host service adapter in `packages/plugin-backlog/src/host/index.ts` and the monitor
dependencies in `monitor.ts`. Keep workflow decisions in the workflows plugin. The backlog
plugin consumes them through the host service contract without importing workflows runtime
code.

Use a dedicated implementation worktree for each change. Keep the existing automation root
for claims, presentations, owner approvals, and monitor records. Resolve the originating change
worktree for review status, readiness, archive, conflict state, and merge authorization.
The checkout lock still protects mutable checkout operations. Do not hold it while waiting for
independent reviewers.

Direct `openspec-apply` prepares its plan in the dedicated implementation worktree, not in the
shared automation root. The root stays free for selection's detached target checkout, so preparing
a second change still works after the first change's lock was released during review. Both
dedicated-worktree resolution and dispatch reject the shared root as a candidate worktree.

A pull request's ownership is checked before its implementation worktree is resolved. A foreign
PR or a malformed PR is ignored without touching another change's worktree. A missing or ambiguous
worktree for an owned change is a refusal for that change's decision, and scanning continues for
the remaining pull requests.

Preserve the following implementation sequence.

1. The owner approves the presented implementation head H1.
2. The monitor checks the receipt and shared integration readiness. It returns the existing
   explicit review start only when a review is eligible and missing.
3. The current integration PASS and the normal archive gate permit the standard archive.
   Recheck H1 and the receipt before the archive operation and commit.
4. Record the verified archive commit H2. Keep the standing H1 approval and its presentation
   and wait for H2's green checks; never request a second owner approval for H2.
5. Re-read the live PR decision and exact head pair. Call `workflowsMergeGate.authorize`
   immediately before the existing merge operation. A missing service or denial merges nothing.

An archive merge always requires distinct H1 and H2 and verifies the exact archive-only
transition from the standing H1 approval. A legacy archive record without that verification also
requires confirmed original H1 approval evidence; missing H1 evidence blocks the merge.
`commit-archive` is authorized by the saved archive preparation binding plus the existing H1,
receipt, owner, and archive-transition checks, so the active change directory may already have
moved. Proposal PR updates keep their own path without requiring the implementation merge gate
service. Workflow service adapters validate their method contracts and forward the resolved
change worktree.

A clean base update or local implementation commit on top of the archived head never becomes a recorded clean successor. The monitor records no new `branchHead` and the next decision restores the active change for fresh owner approval. When the archive, clean base update, and unarchive chain is verified and introduces no implementation or plan edit, the standing integration PASS remains valid and zero additional integration rounds are requested; any implementation edit or conflict resolution still requires fresh integration review and approval.

Conflict handling precedes waiting for checks on a stale presentation and precedes remark
processing. An unresolved conflict escalates once without consuming an outstanding remark; the
remark stays for the subsequent update. For an active change, when local resolution is confirmed
complete and still unpublished, the scheduler returns `update` so the ordinary push publishes it
and a fresh integration PASS remains required. For an archived change, `unarchive` takes priority:
the next decision restores the active change while preserving the review obligation, and a later
ordinary update publishes the restored branch without force-pushing.

Archive restoration verifies the exact reverse of the H1–H2 spec transition relative to the
pre-restore state rather than replaying the original delta block. Independent edits to another
scenario in the same requirement therefore survive restoration, both before commit and when a
committed restoration resumes after restart.

Replace the unconditional `revalidate: integration-review` responses in `monitor.ts`.
A verified clean update or no-op preserves integration evidence. A changed head still needs
the applicable new presentation, owner approval, and checks. A remark that changes the
implementation still invalidates review evidence.

On conflict, retain the durable obligation, abort the failed automatic update, and preserve
the branch. Escalate through the existing path when human resolution is needed. Apply a
completed resolution through an ordinary branch update and push. Never force-push.

When an archived implementation needs renewed review, reuse the restore path in
`implementation.ts`. Restore the active change and reverse only the archive's own spec sync,
preserving intervening base changes and conflict evidence. Require the current implementation
approval, applicable reviews, a new archive, and fresh H1 approval covering that archive. Never
start a normal active-change review against a missing change directory.

Proposal PRs keep their existing whole-spec approval and receipt path. Release PR ownership
and the monitor's existing app-authorship restrictions remain unchanged.

### D10. Keep archive and repository approval contracts separate

The agent archive continues to use `integrationArchiveRefusal` and the existing gate in
`gates.ts`, with current coverage including the outstanding conflict obligation. The human
archive path continues to verify adoption evidence only.

`pnpm reviews:check --change <name>`, `--all`, `--push`, and `--staged` remain portable task
approval audits. A fresh clone can verify them without `.dsh`. Their success cannot replace
the local merge decision.

Keep the integration definition under `gateOwnership: own`. Regenerate the tracked retirement
parity report when the definition hash changes and retain all existing baseline cases and
declared differences. The retired soft integration case stays retired.

### D11. Keep provisional lane handoffs tied to their launch reservation

Dispatched write lanes persist handoff entries in `.dsh/workflows/lane-handoff/<change>.json`.
Before a reserved worker launch, a provisional entry uses the reservation's call id as its
assignment. It displaces the previous delivered entry but durably remembers that entry's
delivered head and assignment; the provisional entry itself has no delivered head while the
launch is unconfirmed. Confirming the child replaces the provisional entry with the child
assignment. On a confirmed launch failure without a child binding, roll back only the entry whose
provisional assignment still matches that reservation call id: restore the previous delivered
head and assignment when one existed, or remove the entry when the failed launch was the first
dispatch.

The rollback persists before the reservation is released, so a retry or a host restart reads the
same restored or removed state. A stale failure, delivery, or rollback for an older assignment
cannot overwrite or remove a newer provisional or confirmed entry. A confirmation is bound to the
current provisional reservation identifier: confirming a superseded launch preserves the newer
record, and a repeated confirmation of the same launch keeps a head it already delivered. A worker
that finishes before its launch response is confirmed and its commit published through the common
delivery path without restoring a live assignment. A failed launch result handled by a cold host
recovers the pending reservation by session and call id and runs the same conditional rollback
before releasing the root. When Workflows owns the provisional handoff for a launch it owns that
reservation's release; the standalone goal-continuity guard only releases reservations it owns.
A failed rollback keeps the dispatch failure recorded and blocks merge authorization until repaired.
Readiness still treats a genuinely pending or confirmed dispatch without a delivered head as
unresolved work.

## Risk posture

**Deployment and threat model.** One repository owner uses one workflows host with multiple
concurrent sessions and Git worktrees. Local workflow state is trusted host-managed evidence.
Repository contents, command arguments, PR metadata, moving references, malformed local
records, interrupted operations, and stale reviewer results can be inconsistent or untrusted.
The supported path includes host restart, session resume, concurrent independent reviews, and
ordinary managed Git operations.

The design assumes a trusted local host and filesystem. It does not claim resistance to an
administrator replacing host code or forging arbitrary local state, or enforcement of a plain
manual merge outside the engine.

**Data loss.** Losing, corrupting, or overwriting a persisted review record, approval, run,
receipt, or outstanding conflict obligation counts as data loss. So does discarding owner or
worker changes during recovery or abort. Preserve prior evidence, use atomic publication,
and abort only the managed attempt whose starting state is known.

**Security exposure.** Landing unreviewed implementation code through a managed merge,
accepting a forged receipt or foreign verdict, bypassing a required gate, or exposing sensitive
local evidence through committed records or diagnostics counts as a security exposure.
Unreadable or ambiguous authorization evidence fails closed.

**Acceptance envelope.** A completed change receives one full exit review. Two independent
changes can review concurrently. A verified clean integration needs no additional round.
A recorded conflict requires a fresh covering PASS even at an identical digest. A later
implementation edit or a moved head cannot pass under an earlier authorization.

**Severity and defect budget.** Apply the existing review severity rubric. A reproducible
in-envelope data-loss failure, gate or security bypass, activation contradicting a recorded
stop, or main-path crash is P0. At most two open P1 observations per round may be deferred to
the change's `issues.md` with evidence and follow-up. The focused integration contract keeps the existing review threshold: every prior finding ID must be confirmed, every prior P0 must be closed, no new P0 may appear, and recorded severities must be preserved. Only non-blocking P1 observations with no conformance violation or gap are permitted and recorded without forcing another round; a confirmed scenario violation remains FINDINGS regardless of severity.

## Risks / Trade-offs

- [Readiness delays the last review of one change] → Wait for its own task reviews and lane
  assembly while allowing independent changes to review concurrently.
- [A clean Git merge can introduce a semantic incompatibility] → Keep the full integration
  batch gate and CI on the resulting revision.
- [Generated setup files conflict across changes] → Regenerate from sources during resolution
  and use focused review when the complete result fits the existing limits.
- [An archive move makes the active plan unavailable] → Verify the exact archive transition
  and retain its head relationship, then restore the active change before renewed review.
- [A stale PASS has the same digest as the resolution] → Bind coverage to the durable conflict
  identity and the resolved revision independently of content freshness.
- [A crash occurs between verdict publication and state settlement] → Reconcile only a verified
  covering PASS and preserve the obligation when evidence is uncertain.
- [A different checkout lacks integration evidence] → Complete the managed operation in the
  originating worktree and require a fresh review if adequate evidence is lost.
- [Remote references move after the last client read] → Pin the source head, re-read both
  remote heads immediately before the request, and document the remote API's remaining race.
- [A broad merge parser interferes with unrelated Git work] → Restrict enforcement to managed
  change integration and test lane merges, base updates, unrelated commands, and unsafe forms.

## Migration Plan

1. Freeze the shared readiness, merge-service, record, and test fixture contracts before
   dispatching implementation lanes.
2. Add backward-compatible record readers and the durable conflict state. Preserve existing
   records, approvals, receipts, and runs without a bulk rewrite.
3. Change the shipped integration condition and connect the shared readiness and coverage
   decisions to the review lifecycle and archive gate.
4. Connect managed merge execution and backlog automation. Refuse an unavailable merge
   service instead of falling back to an unchecked merge.
5. Update the operating guide, workflow and approval documentation, backlog instructions,
   fixtures, and regression tests.
6. With no live review running, build the changed packages, regenerate the parity report and
   setup bundle, and verify strict OpenSpec validation, parity, generated output, and the
   integration batch gate.
7. Exercise clean integration, conflict recovery, archive continuity, and concurrent reviews
   in disposable worktrees with a throwaway `DSH_HOME`.

Rollback is a coordinated downgrade of the workflows and backlog packages through the previous
setup version. Preserve all workspace-local evidence. Before resuming a managed integration
under a downgraded version, identify outstanding conflict obligations and require a fresh
integration review for each unresolved case. The older engine cannot enforce the new merge
authorization contract.

## Open Questions

None. Portable integration attestations and server-side enforcement of merges outside the
engine remain separate future decisions.
