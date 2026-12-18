# Spec Delta

## MODIFIED Requirements

### Requirement: Review state on a change row

An active change row SHALL carry the review state beside its completion facts as status dots with
short neutral labels. The label MUST NOT carry colour; the colour MUST live in the dot, and each
colour MUST name one disposition: the success token for a passed or complete state, the warning
token for a state that waits on the reader, the error token for a failed state, and the neutral token
for a running or waiting state. The state MUST be derived from the workflows review records and the
evidence each record binds: the current change-artifact digest for a whole-spec record; for an
integration record, a standard `PASS` MUST use the same shared integration coverage decision as the
archive gate (reviewer binding, the scoped worktree digest when the record carries one or the whole
reviewed-input tree digest otherwise, a verified clean automatic base update, and any outstanding
`review-required` conflict resolution check) and, after a verified clean automatic base update, MUST
also require the current change-artifact digest and reviewed worktree to match the resulting branch
head; this extra card check makes it outdated after an uncommitted self edit that the commit-bound
archive check accepts. `FINDINGS` and `ERROR` MUST use the digest the
record binds (scoped when present, otherwise the whole reviewed-input tree digest). A confirmed missing
local record MUST read as not run, never as a failed review; an existing unreadable or oversized
record is a read failure and MUST omit the integration unit without hiding the row.

The whole-spec record SHALL read as `AI spec review passed`, `AI spec review not run`,
`AI spec review outdated`, `AI spec review failed`, or `AI spec review: N findings`. The integration
record SHALL read as `AI integration review passed`, `AI integration review not run`,
`AI integration review outdated`, `AI integration review failed`, or
`AI integration review: N findings`, and SHALL appear only while the change's task list is non-empty
and fully checked and the workspace's `integration-review` definition is installed and owned; a
reopened plan or a disabled definition SHALL omit it, and the unit SHALL follow the whole-spec unit.
When that record carries a `reviewedHead`, its state SHALL also honor the archive gate's
committed-revision restriction: the recorded revision MUST be contained in the current branch and no
owned implementation path may have changed after it except through a verified clean automatic base
update whose current change-artifact digest and reviewed worktree match the resulting branch head, so
a matching worktree alone SHALL NOT make it current. An outstanding `review-required` merge conflict SHALL keep an
earlier `PASS` outdated until a resolution commit contains the attempted branch and base revisions
and the record covers that conflict resolution.
A live review SHALL read as `AI spec review running · N`, `AI task review · <unit>`, or
`AI code review · N`, and the waiting form SHALL read `Waiting for the AI reviewer`. A live unit MUST
replace only its own unit and MUST NOT be rendered as settled. Every whole-spec or integration state
whose dot is the warning or error token — not run, outdated, N findings, failed — SHALL be a button:
its click SHALL fill the composer with a request that matches its state and names `spec-review` or
`integration-review` respectively (start the review, refresh it, fix the findings and re-run it, or
retry it), without submitting it, and its tooltip SHALL name that action; not run and outdated also
SHALL state that the agent archive needs the review. A passed review MUST NOT be a button.

#### Scenario: Current whole-spec PASS

- **WHEN** the whole-spec record is a PASS whose digest matches the current change artifacts
- **THEN** the row shows `AI spec review passed` with a success dot, and its tooltip names the reviewer, the model, and when the review ran

#### Scenario: Plan edited after the PASS

- **WHEN** the whole-spec record is a PASS whose digest differs from the current change artifacts
- **THEN** the row shows `AI spec review outdated` with a warning dot, does not present the change as reviewed, and clicking it fills the composer with the refresh request

#### Scenario: Missing task approvals

- **WHEN** a change has 16 checked tasks and 14 carry a portable task-review PASS
- **THEN** the row reports 14 of 16 reviewed tasks and names the two missing task numbers

#### Scenario: Uncommitted approval

- **WHEN** a checked task carries a valid portable PASS that is present in the working tree but not committed
- **THEN** the row counts it exactly as the archive gate does, and the commit-backed audit remains the separate `pnpm reviews:check` run

#### Scenario: Findings or error

- **WHEN** the last whole-spec record is findings or an engine error at the current digest
- **THEN** the row shows `AI spec review: N findings` or `AI spec review failed` with an error dot while the label itself stays neutral, and clicking it fills the composer with the fix-the-findings or retry request

#### Scenario: No local record

- **WHEN** the change has no local whole-spec record, for example in a fresh clone
- **THEN** the row shows `AI spec review not run` with a warning dot, a tooltip naming the click action and that archive needs the review, and a click fills the composer with the start-the-review request; it claims no failure

#### Scenario: Current integration PASS

- **WHEN** the change's task list is non-empty and fully checked, its `integration-review` definition is installed and owned, and the integration record is a PASS whose scoped worktree digest matches the current worktree
- **THEN** the row shows `AI integration review passed` with a success dot after the whole-spec unit, its tooltip names the reviewer, the model, and when the review ran, and it is not a button

#### Scenario: Clean base update after the integration PASS

- **WHEN** the base branch advances and a managed base update cleanly merges it into the change branch while changing a reviewed implementation path
- **THEN** the row keeps `AI integration review passed` with a success dot, while a later self edit to an owned implementation path or to the change plan shows `AI integration review outdated` whether or not that edit is committed

#### Scenario: Integration not run after the plan completes

- **WHEN** the change's task list is non-empty and fully checked, the `integration-review` definition is installed and owned, and no local integration record exists
- **THEN** the row shows `AI integration review not run` with a warning dot, its tooltip names the start action and that the agent archive needs the review, and a click fills the composer with the start-the-review request that names `integration-review`

#### Scenario: Worktree changed after the integration PASS

- **WHEN** the integration record is a PASS whose scoped worktree digest differs from the current worktree
- **THEN** the row shows `AI integration review outdated` with a warning dot, does not present the change as reviewed, and clicking it fills the composer with the refresh request that names `integration-review`

#### Scenario: Committed implementation changed after the integration PASS

- **WHEN** the integration record is a PASS with a `reviewedHead` and a later commit changes a reviewed implementation path while the worktree is restored to the reviewed content
- **THEN** the row shows `AI integration review outdated` with a warning dot, does not present the change as reviewed, and clicking it fills the composer with the refresh request that names `integration-review`

#### Scenario: New merge conflict after the integration PASS

- **WHEN** a managed merge records a `review-required` conflict while the integration PASS still matches the unchanged head and digest
- **THEN** the row shows `AI integration review outdated` with a warning dot, does not present the change as reviewed, and clicking it fills the composer with the refresh request that names `integration-review`

#### Scenario: Integration findings or error

- **WHEN** the last integration record is findings or an engine error at the current digest
- **THEN** the row shows `AI integration review: N findings` or `AI integration review failed` with an error dot, and clicking it fills the composer with the fix-the-findings or retry request that names `integration-review`

#### Scenario: Plan incomplete or review disabled

- **WHEN** the change's task list has an unchecked task, is empty, or the `integration-review` definition is not installed or not owned
- **THEN** the row shows no integration unit and keeps its current facts

#### Scenario: Unreadable integration record

- **WHEN** an existing local integration record is unreadable, malformed, or exceeds the record size bound
- **THEN** the row omits the integration unit, keeps its current facts, and does not claim the review was not run

#### Scenario: Plan reopens

- **WHEN** a checked task is unchecked after the row showed a settled integration unit
- **THEN** the next list read omits the integration unit
