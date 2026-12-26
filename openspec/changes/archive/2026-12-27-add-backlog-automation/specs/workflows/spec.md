# Spec Delta

## ADDED Requirements

### Requirement: Automation approval receipt

The `workflows` Host SHALL write the standard adoption receipt for an automation change only after it
verifies a live `APPROVED` review by the repository owner's user account on the exact presented head,
successful `openspec validate <change> --strict`, a current whole-spec `PASS` for the plan in the approved
commit's tree, and green required checks on that head. The owner review SHALL have been submitted after
presentation and MUST remain valid at issuance.

#### Scenario: The owner review writes the receipt
- **WHEN** the owner's `APPROVED` review matches the presented proposal head and the review, strict
  validation, whole-spec `PASS`, and checks are current
- **THEN** the Host signs the adoption receipt for the plan digest computed from the approved commit's tree

#### Scenario: First issuance requires no existing receipt
- **WHEN** the owner approves the first presented plan for a change, all issuance prerequisites pass, and
  no adoption receipt exists
- **THEN** the Host signs the standard adoption receipt without requiring a previously saved receipt

#### Scenario: A direct implementation awaits owner approval
- **WHEN** a directly introduced plan has passed strict validation and whole-spec review but the owner has
  not approved the presented implementation head
- **THEN** the Host writes no adoption receipt and the direct-entry request grants no archive authority

#### Scenario: The app's own review writes nothing
- **WHEN** the automation app's own review or a foreign account's review is read as the approval
- **THEN** no receipt is written and the pull request stays open

#### Scenario: A changed head invalidates the approval
- **WHEN** a commit moves the head after the presented and reviewed digest
- **THEN** no receipt is written for the stale digest

#### Scenario: A revoked approval cannot authorize issuance
- **WHEN** the accepted owner review is dismissed, superseded by a changes-requested review, or no
  longer verifiable before issuance
- **THEN** the Host writes no receipt and does not fall back to an earlier approval

#### Scenario: A red check blocks the receipt
- **WHEN** any pull-request check on the approved digest fails
- **THEN** no receipt is written for that digest


### Requirement: Approval receipt issuance scope

The Host SHALL support issuance for an approved proposal head and an approved implementation head carrying
a directly introduced or revised plan. First issuance MUST NOT require an existing receipt or a separately
merged proposal. For a directly introduced or revised plan, the approved implementation head before
archiving SHALL supply the plan tree.

#### Scenario: A direct implementation receives its first receipt
- **WHEN** an implementation pull request introduces the plan and its implementation together without a
  separate proposal pull request, the owner approves the presented implementation head, and strict
  validation, the whole-spec `PASS`, and required checks are current
- **THEN** the Host computes the plan digest from that approved implementation head and signs the first
  adoption receipt for the matching digest before archiving

#### Scenario: An approved implementation revises an adopted plan
- **WHEN** a merged proposal carried plan A and the owner approves an implementation head carrying revised
  plan B with successful strict validation, a current whole-spec `PASS` for B, and green required checks
- **THEN** the Host signs an adoption receipt for B's digest computed from the approved implementation
  head, and the receipt for A grants no authority over B


### Requirement: Plan digest and receipt binding

The Host SHALL compute the plan digest from the approved commit's tree and verify that it equals the
current whole-spec `PASS` digest. It MUST NOT substitute a working-copy digest or a digest supplied by the
automation for that computation. The receipt MUST be host-signed and bind the workspace, change name, and
verified plan digest. It MUST NOT authorize a later `PASS` for another plan under the same change name.

#### Scenario: The working copy differs from the approved commit
- **WHEN** the working copy has a current whole-spec `PASS` for a plan whose digest differs from the plan
  in the approved commit's tree
- **THEN** the Host refuses issuance and writes no receipt for the unapproved working-copy plan

#### Scenario: The approved commit tree cannot be verified
- **WHEN** the Host cannot read the approved commit's tree or establish its plan digest
- **THEN** the Host writes no receipt and reports the missing evidence

#### Scenario: A later plan does not reuse the receipt
- **WHEN** the change was re-planned and a new whole-spec `PASS` exists under the same change name
- **THEN** the receipt's digest does not match the new `PASS` and the archive gate refuses until the owner
  approves the new plan and the Host issues its matching receipt


### Requirement: Receipt signing authority

Only the `workflows` Host SHALL sign adoption receipts. Backlog automation MUST NOT generate a review
verdict or sign a receipt. A model-originated receipt write MUST be refused.

#### Scenario: The model cannot write the receipt
- **WHEN** a model-originated write targets `.dsh/workflows/receipts/`
- **THEN** the write is refused


### Requirement: Receipt verification for automation selection

The `workflows` Host SHALL expose read-only receipt verification for a supplied workspace, change name,
and commit tree. It SHALL verify the Host signature, workspace, change name, authenticated plan digest,
and current whole-spec `PASS` evidence. The Host SHALL compute the plan digest from the supplied commit
tree and require equality between that digest, the receipt's signed digest, and the current whole-spec
`PASS` digest.

#### Scenario: A valid receipt is verified
- **WHEN** a host receipt's signature, workspace, and change name are valid and its plan digest matches
  both the supplied commit tree and the current whole-spec `PASS`
- **THEN** the read-only check returns the authorization and writes nothing

#### Scenario: A bad signature is refused
- **WHEN** the signature is invalid while the digest matches
- **THEN** the check returns no authorization and the automation starts no worker

#### Scenario: A receipt belongs to another workspace or change
- **WHEN** a correctly signed receipt names another workspace or change
- **THEN** the check returns no authorization even when the plan digest matches

#### Scenario: The selected commit carries another plan
- **WHEN** a signed receipt matches a saved whole-spec `PASS` but the supplied commit tree contains a
  different plan digest
- **THEN** verification returns no authorization and identifies the digest mismatch

#### Scenario: Whole-spec evidence is missing or stale
- **WHEN** the receipt and supplied commit tree agree but the current whole-spec `PASS` is missing or
  stale
- **THEN** verification returns no authorization and creates no replacement evidence


### Requirement: Verification refuses invalid evidence without writes

Verification SHALL return no authorization when any required evidence is missing, invalid, stale,
unreadable, or inconsistent. It MUST NOT create, replace, repair, or renew a receipt or review record.

#### Scenario: Verification writes nothing
- **WHEN** the check runs successfully or fails
- **THEN** the receipts directory and review records are unchanged


### Requirement: Automation selection requires verified receipt

The automation SHALL use this verification before selecting a merged change for implementation. A failed
check SHALL prevent selection and the automation SHALL start no worker for that change. A failed receipt
check for a merged plan MUST NOT authorize direct entry.

#### Scenario: A merged plan cannot bypass failed verification
- **WHEN** the automation selects an existing merged plan whose receipt fails verification
- **THEN** the automation starts no worker and does not treat the failed check as permission for direct
  entry


### Requirement: Direct-entry receipt verification

A direct-entry change without a previously merged proposal SHALL be eligible for plan preparation and
implementation under its separate owner request and review requirements. The automation SHALL obtain and
verify the authenticated receipt against the approved implementation head before archiving. Direct entry
MUST NOT bypass receipt verification for archive or merge.

#### Scenario: A direct implementation verifies its approved plan
- **WHEN** the owner has approved the implementation head carrying a directly introduced plan and the
  Host has issued its first receipt
- **THEN** the read-only check verifies that receipt against the approved implementation head and the
  current whole-spec `PASS` before the archive command can run


### Requirement: Section review evidence for automation

The `workflows` engine SHALL retain authoritative evidence for each section `task-review` run. The evidence
SHALL identify the run, workspace and reviewed worktree, change, resolved section key and heading ordinal,
reviewed input revision and digest, complete set of covered task ids, settlement state, and verdict when
settled.

#### Scenario: A settled review covers the current assignment
- **WHEN** the recorded run settles with `PASS` for the dispatched worktree, change, section, complete
  current checked task set including every assigned task, and matching reviewed inputs
- **THEN** the engine exposes that run's identity, reviewed input revision and digest, covered task ids,
  and current `PASS` for the assignment


### Requirement: Section coverage set

The covered task set SHALL be the complete set of checked tasks in the reviewed `tasks.md` level-2
section at the frozen review snapshot, including checked tasks with earlier approvals. The reviewed
inputs SHALL bind the covered task ids and texts, change artifacts, and reviewed snapshot content under
the existing section review identity rules. Unchecked tasks MUST NOT be included in the covered set.

#### Scenario: A section includes previously approved tasks
- **WHEN** a dispatched task becomes checked in a section containing other checked tasks with earlier
  approvals
- **THEN** the section review covers every checked task in the section and its evidence records the
  complete set


### Requirement: Automation section PASS assignment identity

For automation, the engine SHALL establish whether a section `PASS` is current against the actual recorded
dispatch assignment and the review run recorded for that assignment. The assignment SHALL identify the
change, section, heading ordinal, dispatched worktree, assigned task ids, and starting revision. The
reviewed input revision SHALL identify the work reviewed after dispatch.

#### Scenario: A different run reviewed the same tasks
- **WHEN** a historical run has a `PASS` for the same change, section, and task ids but belongs to another
  dispatch assignment
- **THEN** the engine does not return that result as a current `PASS` for the recorded assignment


### Requirement: Current section PASS conditions

A section `PASS` SHALL be current for the assignment only when every condition below and in the requirement "Section PASS coverage conditions" holds. The recorded dispatch worktree SHALL exist and its current review inputs SHALL be verifiable. The settled run SHALL belong to the current assignment and match its recorded review run identity. The reviewed change and section SHALL match the recorded change, section identity, and heading ordinal in that worktree.

#### Scenario: An earlier assignment has a PASS for the same section
- **WHEN** a section has a settled `PASS` from an earlier assignment and a later dispatch assigns
  additional tasks in that section
- **THEN** the earlier result cannot satisfy the later assignment and the engine requires current evidence
  covering the complete checked task set

#### Scenario: The dispatched worktree is missing
- **WHEN** the recorded worktree cannot be inspected and another worktree has a `PASS` for the same
  change and section
- **THEN** the engine reports the missing worktree and grants no current `PASS` from the other location


### Requirement: Section PASS coverage conditions

The following conditions SHALL also make a section `PASS` current for the assignment. Every assigned task SHALL still exist in that section and be checked. The run SHALL explicitly record the complete covered task set, equal to the complete current checked task set of the section and including every assigned task. The reviewed input revision and digest SHALL match the inputs evaluated for that assignment. No later review or change to the reviewed inputs SHALL have invalidated the result.

#### Scenario: A dispatched task remains unchecked or disappears
- **WHEN** an assigned task is unchecked, removed, or moved out of the recorded section
- **THEN** the engine returns no current `PASS` for the assignment even when an earlier review covered
  every remaining checked task


### Requirement: Section review evidence prohibitions

Missing or unverifiable coverage MUST NOT satisfy an automation assignment. The engine MUST NOT infer
historical coverage from the current task list, the assignment's expected coverage, a section title, or
an earlier verdict. A missing worktree, changed task set, mismatched assignment, stale input digest, or
unsettled run MUST NOT yield a current `PASS`.

#### Scenario: A historical PASS has no coverage field
- **WHEN** a settled section record contains `PASS` but omits its covered task set
- **THEN** the engine reports unverifiable coverage and returns no current `PASS` for the assignment

#### Scenario: Coverage omits a dispatched task
- **WHEN** a settled section `PASS` records coverage that excludes an assigned task
- **THEN** the engine rejects the result for that assignment and identifies the missing coverage

#### Scenario: Coverage omits another checked task
- **WHEN** a settled section `PASS` covers every assigned task but omits another currently checked task
  in the same section
- **THEN** the engine returns no current `PASS` because the covered set differs from the complete current
  checked task set

#### Scenario: The checked task set changes after review
- **WHEN** a task is checked or unchecked after the recorded section review settles
- **THEN** the earlier covered set no longer matches the current checked task set and the result cannot
  complete the assignment

#### Scenario: The reviewed inputs change without changing task ids
- **WHEN** the covered task ids remain unchanged but a covered task's text or another reviewed input
  changes after settlement
- **THEN** the earlier input digest is stale and the engine returns no current `PASS`


### Requirement: Current section findings and error visibility

A current `FINDINGS` or `ERROR` SHALL remain visible with the engine's result and MUST NOT complete the
assignment. The engine MUST NOT fall back to an earlier `PASS` when a newer applicable review is pending,
has failed, or lacks verifiable evidence.

#### Scenario: A later review is unsettled
- **WHEN** an earlier section review passed and a later applicable review is queued or running
- **THEN** the engine exposes the pending review and does not return the earlier result as a current
  `PASS`

#### Scenario: A later review has findings or an error
- **WHEN** the current assignment's review settles with `FINDINGS` or `ERROR` after an earlier `PASS`
- **THEN** the engine exposes the current verdict and result and the earlier `PASS` cannot complete the
  assignment


### Requirement: Section review unit boundary

Tasks outside a resolvable level-2 section SHALL retain their existing individual review units. The
automation evidence contract MUST NOT change the existing review queue, deduplication, retry, settlement,
or portable approval publication rules.

#### Scenario: A task outside a section retains its review unit
- **WHEN** an assigned task belongs to no resolvable level-2 section
- **THEN** the engine evaluates it through its existing individual task-review unit


### Requirement: Read-only review status for automation

The `workflows` Host SHALL expose read-only review status that permits automation to verify the current
whole-spec, task-review, and integration-review evidence applicable to a change. For each requested
section assignment, the status SHALL expose the engine's run identity, reviewed input revision and
digest, recorded coverage, settlement state, verdict when settled, and whether the evidence is current
for that assignment.

#### Scenario: Automation reads a settled section review
- **WHEN** automation requests status for a recorded dispatch assignment whose review has settled
- **THEN** the Host returns the engine's recorded evidence and its current applicability to that assignment
  without changing the evidence

#### Scenario: Integration status is read before archive
- **WHEN** automation requests integration-review status for the final implementation revision
- **THEN** the Host reports whether the engine has a current integration-review `PASS` for that revision
  without starting or settling a review


### Requirement: Status reads bind recorded assignments

Status reads SHALL use the actual recorded dispatch assignment and review run identity. They MUST NOT
derive a worktree or assignment from the position of a section in a filtered list. Missing, stale,
incomplete, or unverifiable evidence SHALL be distinguishable from a current `PASS`. The status SHALL
identify the reason an assignment cannot advance and preserve the engine's current `FINDINGS` or `ERROR`
result when applicable.

#### Scenario: A filtered status request preserves assignment identity
- **WHEN** earlier lanes are omitted from a subsequent status request
- **THEN** the Host evaluates each remaining lane against its recorded worktree, assignment, and review
  run identity regardless of its position in the request

#### Scenario: A pending review remains pending
- **WHEN** automation polls a recorded review that has not settled
- **THEN** the Host reports its pending state without starting another review or manufacturing a verdict

#### Scenario: Missing evidence remains missing
- **WHEN** a status request finds no authoritative record or finds a record without the required coverage
- **THEN** the Host reports the missing evidence and creates no replacement record or approval


### Requirement: Authoritative review evidence boundary

The engine's own run records and authenticated evidence SHALL remain authoritative. Backlog automation
MAY retain the identities of the evidence it consumes and its expected assignment coverage in its private
journal. A journal entry, worker report, model claim, or public issue or pull-request comment MUST NOT
establish a verdict or supply missing review evidence.

#### Scenario: A journal entry cannot establish a PASS
- **WHEN** the backlog journal records a successful review but the engine cannot verify a current `PASS`
  for the recorded assignment
- **THEN** the Host returns no current `PASS` and leaves the engine's evidence unchanged


### Requirement: Read-only status side effects

Reading status MUST NOT start, retry, settle, or adopt a review, enable global review autostart, create
or replace a review record, publish a portable approval, sign or replace a receipt, or close a gate.
Repeated reads SHALL leave the underlying review and receipt evidence unchanged.

#### Scenario: Repeated polling changes no evidence
- **WHEN** automation repeatedly reads review status while waiting for a workflow transition
- **THEN** the reads create or replace no review records, portable approvals, or receipts and leave all
  gate decisions and review autostart settings unchanged

## MODIFIED Requirements

### Requirement: Pre-execute archive gate

The engine SHALL refuse `openspec archive <change>` while a required review or spec-review step is open, no authenticated completed `change-intake` run or authenticated receipt exists, the current whole-spec `PASS` record is missing or stale, or the task list is complete and non-empty and the current `integration-review` `PASS` is missing or stale. A receipt MUST verify its host HMAC; a forged or unsigned receipt MUST NOT satisfy the gate. For a host receipt that carries a plan digest, the gate SHALL compare that digest with the current whole-spec `PASS` digest and MUST refuse a mismatch. The refusal SHALL name the run, step, and missing evidence. It MUST allow the archive when the evidence is present and MUST NOT treat a text claim as evidence. When the parser cannot read a shell command as exactly one documented archive invocation or archive move, the engine SHALL refuse the call with the existing "could not be parsed safely" reason instead of allowing it when the command names an archive invocation or an archive move; a command that names no archive SHALL NOT be refused by this rule. The value of a `-m`/`--message` option of a `git commit` command or a `--body` option of a `gh pr create` command is prose data: the engine MUST NOT read an archive mention inside that value as an invocation or move, and SHALL NOT refuse a command whose only archive mention is such a value. The exemption is scoped to those verified pairs: an option value on another subcommand or executable, a global option before the subcommand, a git alias prefix, a command wrapper, or a positional argument a shell evaluates is not data. A single readable command whose executable is `openspec` and whose subcommand is a known non-archive action (for example `validate`, `status`, `show`, `list`, `instructions`, or `new`) is not an archive invocation and SHALL NOT be refused by this rule. Both exemptions cover literal data only: an executable position or archive subcommand, a command wrapper or substitution that evaluates text, a parenthesized or other evaluated subexpression, a command that places an option or another token before the subcommand, an unknown subcommand, a value the scan cannot delimit (unquoted, unterminated, escaped, or carrying a substitution), or any shell control keeps the existing textual rule. A quoted or commented mention outside these data positions is refused rather than interpreted.

#### Scenario: Archive is refused

- **WHEN** a required review step is open for the change
- **THEN** the archive is refused with the run, step, and missing evidence

#### Scenario: No intake run

- **WHEN** no completed `change-intake` run or authenticated receipt exists for the change
- **THEN** the archive is refused with the missing intake run and its next step

#### Scenario: Stale review blocks archive

- **WHEN** the whole-spec record's digest does not match the current change artifacts
- **THEN** the archive is refused with the stale record and the next review action

#### Scenario: Stale integration review blocks archive

- **WHEN** the task list is complete and non-empty and the integration record is missing or its worktree digest is stale
- **THEN** the archive is refused with the stale integration review and the next review action

#### Scenario: Adopted change archives

- **WHEN** a pre-existing change has a valid host-authenticated adoption receipt
- **THEN** the archive gate accepts the receipt and does not require a recreated directory

#### Scenario: Receipt survives pruning

- **WHEN** the run history is pruned after a successful intake and the current whole-spec `PASS` record exists
- **THEN** the valid authenticated receipt still lets the archive gate accept the completed intake

#### Scenario: Archive is allowed

- **WHEN** every required step has verified evidence
- **THEN** the archive is allowed

#### Scenario: Text claim is refused

- **WHEN** the model claims the review passed without a PASS record
- **THEN** the archive remains refused

#### Scenario: Separator cannot hide an unparsed archive

- **WHEN** a shell command contains `openspec archive <change>` after a `;`, `&&`, `||`, newline, or `cd` compound command and the parser cannot read it as one documented invocation
- **THEN** the call is refused with the "could not be parsed safely" reason and the command does not run

#### Scenario: Quoted or compound archive move is refused

- **WHEN** a command moves a change into the archive with a quoted destination or another command after the destination, such as `git status; git mv openspec/changes/auth "openspec/changes/archive"` or `cd .; mv openspec/changes/auth openspec/changes/archive; pwd`
- **THEN** the call is refused with the "could not be parsed safely" reason and the move does not run

#### Scenario: A quoted or commented mention is refused

- **WHEN** a command contains an archive invocation or archive move only inside quoted text that is not a `-m`, `--message`, or `--body` value, or inside a comment
- **THEN** the call is refused with the "could not be parsed safely" reason rather than interpreted

#### Scenario: A commit message is data

- **WHEN** a `git commit` command's `-m`, `--message`, or `--body` value names `openspec` and `archive`, as in `git commit -m "openspec/changes/auth: the archive gate reads"`, and no executable position names an archive action
- **THEN** the archive gate does not refuse the call and the commit runs

#### Scenario: The documented archive form stays gated

- **WHEN** the model runs the documented `openspec archive <change>` form without the required evidence
- **THEN** the archive is still refused with the run, step, and missing evidence, exactly as before this change

#### Scenario: An evaluated message value is not data

- **WHEN** a `git commit -m` value contains a command substitution such as `$(openspec archive auth)`
- **THEN** the call is refused with the "could not be parsed safely" reason and the command does not run

#### Scenario: A wrapper's positional argument is not data

- **WHEN** a message option on a non-allowlisted wrapper, such as `bash -c 'eval "$1"' --message "openspec archive auth"`, passes the archive mention as a positional argument the wrapper evaluates
- **THEN** the value is not masked, the call is refused with the "could not be parsed safely" reason, and the command does not run

#### Scenario: A git alias is not a verified pair

- **WHEN** a `git` command begins with a `-c` alias prefix and an arbitrary subcommand, such as `git -c alias.review='!bash -c' review -m 'openspec archive auth'`
- **THEN** no mask is applied, the call is refused with the "could not be parsed safely" reason, and the alias does not run

#### Scenario: An escaped quote does not start a data mask

- **WHEN** a `git commit -m` value contains an escaped quote and a following command substitution, such as `git commit -m "a \" -m '$(openspec archive auth)' \" b"`
- **THEN** the uncertain quote boundary abandons the mask, the substitution stays scanned, and the call is refused with the "could not be parsed safely" reason

#### Scenario: A parenthesized subexpression is not a non-archive command

- **WHEN** a command places an archive invocation in a parenthesized subexpression of an allowed OpenSpec command, such as `openspec validate (openspec archive auth)`
- **THEN** the predicate rejects the command, the call is refused with the "could not be parsed safely" reason, and the subexpression does not run

#### Scenario: Prose data does not hide an executable archive

- **WHEN** a command contains a `git commit -m` value naming `openspec` and `archive` and, after a shell separator, places `openspec archive <change>` in the executable position
- **THEN** the message value is data, but the call is refused because the executable invocation is still gated, and the command does not run

#### Scenario: A readable non-archive OpenSpec command is allowed

- **WHEN** a change name contains the word `archive` and the model runs one readable command such as `openspec validate narrow-archive-scan-to-invocations --strict`, `openspec status --change <name>`, or `openspec instructions archive --change <name>`
- **THEN** the command is not an archive invocation and is allowed to run

#### Scenario: A non-archive OpenSpec exemption cannot hide an archive

- **WHEN** a command places `archive` in the OpenSpec subcommand position, such as `openspec "archive" auth`, or places an option or another command before it, such as `openspec --store team archive auth`, or adds a shell control
- **THEN** the call is refused with the "could not be parsed safely" reason, or, when one documented archive form is readable, by the archive evidence gate

#### Scenario: Benign compound command is not an archive

- **WHEN** a compound shell command names no archive invocation or archive move
- **THEN** the archive gate does not refuse it and the call proceeds

#### Scenario: A matching automation receipt is accepted

- **WHEN** a host receipt's signed plan digest equals the current whole-spec `PASS` digest and the other archive evidence is present
- **THEN** the archive gate accepts the receipt and allows the archive

#### Scenario: A receipt for an older plan is refused

- **WHEN** a host receipt's signed plan digest belongs to plan A and the current whole-spec `PASS` belongs to plan B
- **THEN** the archive gate refuses the archive even when the task and integration evidence is green
