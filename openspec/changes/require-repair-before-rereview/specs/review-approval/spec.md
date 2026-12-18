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
and preserve the prior verdict. The approval SHALL keep the existing field set, so the audit commands,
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
committed or rollback completes; archived-change audits and portable record formats stay unchanged.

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

- **WHEN** `pnpm reviews:check --change <name>` runs while an exceptional publication has written portable approvals but has not committed the new local verdict or completed rollback
- **THEN** those approvals are reported as unavailable/missing, the audit is not archive-ready, and it becomes ready only after the new verdict commit or completed rollback

#### Scenario: Install the hook

- **WHEN** a contributor runs `pnpm hooks:install`
- **THEN** the repository's pre-push hook is selected and a subsequent push runs the audit

#### Scenario: No export fallback

- **WHEN** a contributor looks for a way to copy a local `.dsh` record into an approval after Release B
- **THEN** the audit and the documentation name the native task review instead, and no export command exists
