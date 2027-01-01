# Spec Delta

## MODIFIED Requirements

### Requirement: Single plugin-owned delivery guidance

The OpenSpec guidance bundle SHALL ship one generic execution policy as
`assets/guidance/delivery-guidance.md`, appended to the loaded bodies of the official
`openspec-propose`, `openspec-update-change` and `openspec-apply-change` skills. It SHALL ship
`assets/guidance/archive-guidance.md` appended only to `openspec-archive-change`. Each asset is
the packaged source for its rules; `openspec/config.yaml` MUST NOT duplicate them, and neither
guidance MAY reference removed Workflows services.

#### Scenario: Loaded skills receive the policy

- **WHEN** the model or user loads `openspec-propose`, `openspec-update-change` or
  `openspec-apply-change`
- **THEN** the loaded body contains the plugin-owned delivery guidance after the upstream body and
  before the adapter note

#### Scenario: Archive receives its completion guidance

- **WHEN** the model or user loads `openspec-archive-change`
- **THEN** the loaded body contains the plugin-owned archive guidance after the upstream body and
  before the adapter note, and contains neither the delivery guidance nor reviewer routing

#### Scenario: Explore stays separate

- **WHEN** the model loads `openspec-explore`
- **THEN** it receives the plugin-owned Explore collaboration guidance appended to the loaded body,
  not the Propose/Update/Apply delivery guidance or archive guidance

#### Scenario: Repository config carries facts only

- **WHEN** the repository's `openspec/config.yaml` contains language, repository rules or issue
  conventions
- **THEN** it does not contain the Explore collaboration or delivery or archive policy markers
  owned by the OpenSpec plugin

### Requirement: Final PR task

The PR task SHALL open the PR after integration PASS and GIF preparation, include the change link,
review records, checks, GIF and deferred findings, and keep the worktree. The implementation PR
SHALL stay separate from the plan PR and MUST NOT include an unmerged plan. Before opening or updating
it, the task SHALL refresh the branch from the current target branch, resolve conflicts, rerun
required checks when code or base changed, and verify no merge conflicts. Every change's final
`tasks.md` group SHALL include that refresh and check. Merge, spec sync and archive stay separate.

#### Scenario: PR review

- **WHEN** the implementation PR is opened
- **THEN** the human reviewer can see the change link, review records, checks, GIF evidence and
  deferred non-blocking findings, and the worktree remains available

#### Scenario: Separate plan and implementation PRs

- **WHEN** the change has a merged plan PR and completed implementation
- **THEN** the implementation PR contains only implementation, tests, generated outputs, task progress and review evidence, not the unmerged plan artifacts

#### Scenario: Merge is separate

- **WHEN** the implementation PR is open and reviewed
- **THEN** no merge, spec sync, archive or records-only PR has been performed by the PR task, and
  the owner merges and verifies the release separately

#### Scenario: Branch refreshed before PR

- **WHEN** the PR is opened or updated after the target branch advanced
- **THEN** the working branch contains the current target branch, conflicts are resolved, required
  checks are rerun when code or the base changed, and the PR is mergeable with no merge conflicts

#### Scenario: Release verification precedes archive

- **WHEN** the owner merges the implementation PR and verifies the published release
- **THEN** spec sync and archive remain untouched until the owner explicitly invokes
  `/openspec-archive-change <name>`, which opens the third PR

## ADDED Requirements

### Requirement: Archive completion command and third PR

On explicit `/openspec-archive-change <name>` after release verification, the agent SHALL prepare
one archive PR from fresh main. It verifies the merged implementation PR and release, closes only
evidenced closeout tasks, syncs delta specs, archives the change and writes final delivery facts.
It MUST NOT merge, auto-merge, push to main, tick unevidenced work or create duplicate PRs.

#### Scenario: Three-PR normal cycle

- **WHEN** a change completes propose, apply and archive after release verification
- **THEN** the owner gets PR #1 for the plan, PR #2 for implementation and PR #3 for completion
- **AND** no records-only PR or manual panel Archive click is required
- **AND** additional PRs are allowed only for real additional review, defect or out-of-plan work

#### Scenario: Archive invocation is owner confirmation

- **WHEN** the owner invokes `/openspec-archive-change <name>`
- **THEN** the invocation confirms that the implementation PR was merged and the release was
  published and verified
- **AND** the agent verifies the merge commit and confirmed release version before preparing
  delivery facts
- **AND** it stops without changing main when the merge or release cannot be verified

#### Scenario: Evidence-backed task closure

- **WHEN** tasks remain unchecked at archive invocation
- **THEN** the agent checks only closeout tasks whose completion is evidenced by the verified merge
  or confirmed release
- **AND** it stops and names the task when any implementation, review or verification task is
  incomplete or lacks evidence, without ticking it or archiving the change

#### Scenario: Sync validation and archive collision

- **WHEN** every delta applies cleanly to main specs and validates
- **THEN** the archive PR contains the synchronized main specs and updated checked tasks
- **AND** when a delta conflicts with accepted requirements, validation fails, or the archive target
  already exists, the agent stops without changing main and preserves the prepared branch

#### Scenario: Archive PR contents and final confirmation

- **WHEN** archive preflight passes
- **THEN** the archive PR contains `delivery.json` with `implementationPr` merged and its verified
  merge commit, `release` released, `sync: true`, synchronized main specs, checked closeout tasks
  with evidence, and the change moved under `openspec/changes/archive/`
- **AND** the agent does not merge the PR; the owner merges it
- **AND** main shows Done-Done only after the archive PR merges, while before merge main keeps
  the previous committed state

#### Scenario: No self-recorded PR merge

- **WHEN** the archive PR is prepared
- **THEN** delivery schema 1 remains unchanged with no third-PR field and no post-merge PR is
  created
- **AND** the final confirmation in main is the presence of the archived change with final
  delivery facts and all tasks checked
- **AND** a prepared archive branch may display final state before merge while main remains
  authoritative

#### Scenario: Idempotent retry and recovery

- **WHEN** the command is repeated after a partial failure, a failed push or a failed PR creation,
  including after the change folder was already moved on the archive branch
- **THEN** the agent resumes or reuses the existing archive branch or PR, verifies its final facts
  and validation, pushes or updates it and reopens a closed PR when possible without creating a
  duplicate
- **AND** when the change is already archived in fresh `origin/main`, it reports completion
  without creating another PR

#### Scenario: Unmerged archive branch is not completion

- **WHEN** the change is archived only on a prepared branch or unmerged archive PR and fresh
  `origin/main` still has the active change
- **THEN** the agent does not report the change as completed in main and resumes that branch or PR
- **AND** only the archive present in fresh `origin/main` counts as final completion

#### Scenario: Failure or cancel leaves main unchanged

- **WHEN** validation or PR creation fails or the archive PR is closed without merge
- **THEN** main is unchanged and the change remains active
- **AND** the owner can repeat `/openspec-archive-change <name>` without data loss

### Requirement: Archive command binding and managed-write scope

The review gate SHALL recognize `/openspec-archive-change <name>` and bind an active named change
without widening managed writes. Archive preparation SHALL run on a fresh branch or worktree and
MUST NOT receive reviewer routing or require new implementation reviews for its documentation-only
PR.

#### Scenario: Explicit archive command binds the change

- **WHEN** a user or model invokes `/openspec-archive-change add-auth`
- **THEN** the review gate binds the session to the active change `add-auth` and marks the session
  as an OpenSpec workflow session

#### Scenario: Managed writes keep existing safeguards

- **WHEN** archive preparation edits specs, the change directory or review records
- **THEN** writes inside the change or review directories remain allowed and writes outside them
  require the existing current spec-review PASS, merged plan PR and current plan digest
- **AND** the archive change does not widen managed-write permissions for any session

#### Scenario: Archive is not a reviewer workflow

- **WHEN** the archive skill guidance is delivered
- **THEN** it carries no generated reviewer-routing block and grants no reviewer role

#### Scenario: Fresh archive branch

- **WHEN** archive preparation starts
- **THEN** the agent works on a separate branch or worktree from fresh `origin/main`
- **AND** when an unmerged archive branch or PR already exists, it resumes that branch or PR
  instead of creating a duplicate
- **AND** main remains untouched until the owner merges the archive PR

#### Scenario: Binding after an archive move

- **WHEN** archive move removes the active change directory from the working branch
- **THEN** clearing the session's active-change binding is expected and does not mark the change
  complete
- **AND** a repeat of the command checks fresh `origin/main` for final completion and otherwise
  resumes the prepared archive branch/PR by branch and PR state

#### Scenario: Documentation-only archive PR needs no new implementation review

- **WHEN** the archive PR contains only synchronized specs, archived change artifacts, checked
  closeout tasks and final delivery facts
- **THEN** no new lane or integration review is required
- **AND** the PR records `openspec validate --specs` and change validation results for owner review
