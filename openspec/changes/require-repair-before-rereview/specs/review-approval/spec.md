# Spec Delta

## MODIFIED Requirements

### Requirement: Approval producer

The workflows review executor SHALL be the only producer of a committed task approval. It SHALL write
`openspec/changes/<change>/reviews/<taskId>.json` atomically before its local record, and a failed write
SHALL publish no `PASS`. Outside an owner-authorized exceptional unchanged round with a prior blocking
settlement, a failed write SHALL replace the local record with `ERROR`; during such an exceptional
round, every partial approval SHALL be rolled back, the prior local blocking record SHALL stay
byte-identical and authoritative while its binding matches, the diagnostic SHALL stay on the run, and
no new `PASS` SHALL exist. Before the first portable approval write of such an exceptional round, the
durable rollback record SHALL be persisted; failure to persist it SHALL prevent every approval write
and preserve the prior verdict. Rollback MUST remain unfinished and the corresponding durable journal
entry MUST be retained while the Git index contains an approval from that interrupted publication,
even after recovery removes or restores the working file. Recovery MUST NOT modify the Git index
automatically. The approval SHALL keep the existing field set, so the audit commands,
the archive marker, and an archived change format are unchanged. The retired `reviews:export` command SHALL NOT
produce an approval: a record that exists only in the local `.dsh/delegation/**` scratch SHALL NOT be
copied, counted, or audited as an approval.

#### Scenario: Review executor publishes the approval

- **WHEN** a native task review returns PASS
- **THEN** the approval is written at its committed path before the local record and carries the verdict, the digest, the task id, the change, and the target

#### Scenario: Failed publication approves nothing

- **WHEN** the approval cannot be written
- **THEN** outside a preserved exceptional settlement no approval exists, the local record becomes `ERROR`, and the run names the failed path; in an owner-authorized exceptional unchanged round with a prior blocking settlement, partial approvals are rolled back, the prior record stays byte-identical and authoritative, and the diagnostic stays on the run

#### Scenario: Exceptional publication failure preserves prior findings

- **WHEN** the second portable approval write of an owner-authorized exceptional round fails after a prior `FINDINGS` settlement on a section with two covered tasks
- **THEN** every approval written by that attempt is rolled back, the prior `FINDINGS` record stays byte-identical, no new `PASS` exists, and the local record is not replaced with `ERROR`

#### Scenario: Audit is producer-agnostic

- **WHEN** `pnpm reviews:check` reads a change whose approvals were written by the executor and a change whose approvals were written before the legacy runtime was deleted
- **THEN** both produce identical results for the same fields

#### Scenario: Legacy-only scratch produces no approval

- **WHEN** a checked task has a local `.dsh/delegation/task-review/<change>/tasks/<taskId>.json` PASS and no committed approval
- **THEN** no approval is written, the audit reports the task as missing, and the remedy is the native task review, not the retired export command

### Requirement: The approval audit is one command

The repository SHALL provide `pnpm reviews:check --change <name>`, `pnpm reviews:check --all`, and
`pnpm reviews:check --push`, plus `pnpm hooks:install` for the pre-push hook. The missing-approval output
MUST name the change, the task number and text, the expected record path, and the exact supported
`workflows` review call with the explicit task selector:
`workflows(action: "start", definitionId: "<the definition for the selected approval taskRule, default task-review>", change: "<change>", task: "<taskId>")`. The
retired `reviews:export` command is not part of the audit surface. The archive workflow guidance and the
contributor documentation MUST point at the audit before an archive. The active-change audit
(`--change <name>`) MUST consult durable pending exceptional-publication rollback data and exclude any
portable approval created or replaced by that unfinished attempt until the new local verdict is
committed or rollback completes. Rollback remains pending while the Git index contains that
publication's approval, including when the working file is restored from the index and its bytes
match the staged approval. A missing rollback journal means no pending publication, while an
unreadable or malformed journal fails closed and withholds affected approvals. Archived-change audits
and portable record formats stay unchanged.

#### Scenario: Audit an active change

- **WHEN** a contributor runs the audit for an active change with an unreviewed checked task
- **THEN** the output lists the task and the exact `workflows` review call, and exits non-zero

#### Scenario: Non-default task rule

- **WHEN** `openspec/review-approval.json` selects a supported non-default `taskRule`
- **THEN** the printed recovery call names that rule's workflow definition and the resulting approval satisfies the audit

#### Scenario: Audit all archived changes

- **WHEN** a contributor runs the full audit
- **THEN** it reports every archived change's coverage, including the pre-cutoff historical baseline and the documented exception, and fails only for a post-cutoff violation

#### Scenario: Active audit excludes unfinished exceptional approvals

- **WHEN** `pnpm reviews:check --change <name>` runs while an exceptional publication has written portable approvals but has not committed the new local verdict or completed rollback, including when recovery has restored or removed the working file but the Git index still contains the interrupted publication's approval
- **THEN** those approvals are reported as unavailable/missing and the audit is not archive-ready, even if the working file is restored from the index
- **AND** the affected approvals may be evaluated under the existing approval rules only after the new verdict commits or recovery completes rollback with no unfinished approval from that publication remaining in the index

#### Scenario: Install the hook

- **WHEN** a contributor runs `pnpm hooks:install`
- **THEN** the repository's pre-push hook is selected and a subsequent push runs the audit

#### Scenario: No export fallback

- **WHEN** a contributor looks for a way to copy a local `.dsh` record into an approval after Release B
- **THEN** the audit and the documentation name the native task review instead, and no export command exists

### Requirement: Staged archive audit

The repository SHALL provide `pnpm reviews:check --staged` and a tracked `.githooks/pre-commit` hook selected by `pnpm hooks:install` once per clone. The command SHALL audit every staged change under `openspec/changes/archive/` and fail closed when a checked task lacks a matching PASS. It SHALL also inspect staged portable approvals under an active change or a newly indexed archived change: a staged approval covered by a pending exceptional-publication rollback for its change MUST be refused before it can be committed and carried to another worktree, and an added or modified approval in the index MUST match the currently accepted approval bytes on disk. A missing or mismatched on-disk approval (including a staged blob left behind after rollback) is refused without changing the index. Rollback MUST remain pending and retain the corresponding journal entry while the Git index contains an approval from that interrupted publication, even after recovery removes or restores the working file. The staged audit MUST refuse that approval even when the working file is subsequently restored from the index and the bytes match. Neither recovery nor audit SHALL modify the Git index automatically. Once the index no longer contains that publication's unfinished approval and recovery completes rollback, the existing staged audit rules apply. A missing rollback journal means no pending rollback; an unreadable or malformed journal fails closed. A commit with no staged archive or approval path passes; an unknown range or unreadable evidence fails closed and names `pnpm reviews:check --all`. The pre-push and CI audits remain authoritative.

#### Scenario: Staged unapproved archive

- **WHEN** a commit stages a change under `openspec/changes/archive/` and a checked task has no matching PASS
- **THEN** `reviews:check --staged` exits non-zero, names the task and record path, and the commit is refused

#### Scenario: Staged unfinished exceptional approval is refused

- **WHEN** a commit stages an active change's portable approval file while its exceptional publication is pending rollback and the local verdict is still the prior blocking record
- **THEN** `reviews:check --staged` exits non-zero, names the affected approval and pending rollback, and the commit is refused before another worktree can accept it

#### Scenario: Staged approval after working-file rollback is still refused when the index is stale

- **WHEN** an approval was staged before rollback, the hook refused the first commit, recovery then removed or restored that on-disk approval, and the same staged blob is submitted for commit again without being unstaged or restaged
- **THEN** the index content does not match the currently accepted on-disk approval, the corresponding journal entry remains pending, `reviews:check --staged` exits non-zero, the commit is refused, and the index is not modified

#### Scenario: Restoring an unfinished approval from the index does not authorize it

- **WHEN** an exceptional publication's approval was staged before the local verdict commit, recovery removed or restored the working file, and the working file is then restored from the unchanged index
- **THEN** the staged and working-file bytes match but the corresponding rollback journal entry remains pending, `reviews:check --change <name>` withholds the approval, and `reviews:check --staged` exits non-zero and names the pending rollback
- **AND** the commit is refused, the index is unchanged, and archive, completion coverage, integration readiness, and managed merge remain blocked

#### Scenario: Removing the unfinished approval from the index permits rollback completion

- **WHEN** the index no longer contains the interrupted publication's approval and recovery can complete all remaining restoration work
- **THEN** recovery clears the corresponding pending journal entry without modifying the index, and the active and staged audits re-evaluate the remaining evidence under the existing approval rules
- **AND** completing rollback grants no approval by itself

#### Scenario: Staged manual archive of an unfinished approval is refused

- **WHEN** an exceptional publication wrote the last missing portable approval, the host stopped before the local verdict commit, and the owner manually moves the change directory under `openspec/changes/archive/` and stages that approval for the first time
- **THEN** `reviews:check --staged` maps the archived path to its change, consults the pending rollback for that change, refuses the commit, and leaves the pending approval out of the repository

#### Scenario: Staged approved archive

- **WHEN** a commit stages an archived change whose checked tasks all have matching PASS records
- **THEN** the staged audit exits zero

#### Scenario: Non-archive commit

- **WHEN** a commit stages no path under `openspec/changes/archive/` and no portable approval path of an active change
- **THEN** the staged audit exits zero without a full archive audit

#### Scenario: Unknown staged range

- **WHEN** the staged range cannot be determined or the evidence cannot be read
- **THEN** the audit fails closed and prints the full audit command

#### Scenario: Fresh clone hook

- **WHEN** a fresh clone on Windows runs `pnpm hooks:install` and then `git commit`
- **THEN** the pre-commit hook runs the staged audit from the tracked hooks
