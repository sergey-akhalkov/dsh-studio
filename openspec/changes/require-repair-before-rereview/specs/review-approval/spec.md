# Spec Delta

## MODIFIED Requirements

### Requirement: Approval producer

The workflows review executor SHALL be the only producer of a committed task approval. It SHALL write
`openspec/changes/<change>/reviews/<taskId>.json` atomically before its local record, and a failed write
SHALL publish no `PASS`. Outside an owner-authorized exceptional unchanged round with a prior blocking
settlement, a failed write SHALL replace the local record with `ERROR`; during such an exceptional
round, every partial approval SHALL be rolled back, the prior local blocking record SHALL stay
byte-identical and authoritative while its binding matches, the diagnostic SHALL stay on the run, and
no new `PASS` SHALL exist. The approval SHALL keep the existing field set, so the audit commands, the
archive marker, and an archived change are unchanged. The retired `reviews:export` command SHALL NOT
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
