# Spec Delta

## MODIFIED Requirements

### Requirement: Focused re-review context

After `FINDINGS` at a different digest for the same task or section and the same checked-task coverage, the next prompt SHALL carry the prior findings and a bounded diff between the reviewed trees. If the prior tree is unavailable, the task or section prompt SHALL carry the findings alone and name the missing input. Changed section coverage SHALL require a full review. `spec-review` SHALL remain full.

#### Scenario: Previous findings and diff are rendered

- **WHEN** a task or section review has a prior `FINDINGS` record at a different digest
- **THEN** the next prompt names every prior finding by its stable per-record id and includes the diff between the prior reviewed tree and the current tree, bounded with the changed-path list

#### Scenario: Unavailable tree falls back to findings-only

- **WHEN** the prior task or section record has no reviewed tree or its object is no longer in the repository
- **THEN** the prompt carries the prior findings, states that the diff is unavailable, and starts the review

#### Scenario: Expanded section coverage is a full review

- **WHEN** a section review re-runs after a prior `FINDINGS` record that covered a different set of tasks
- **THEN** the review is a full review, because a newly covered task may have existed before the prior reviewed tree

#### Scenario: Whole-spec review is unchanged

- **WHEN** `spec-review` re-runs after a prior whole-spec `FINDINGS`
- **THEN** its prompt receives no focused sections

### Requirement: Previous-finding confirmation

On a focused re-review, the verdict SHALL confirm every prior finding by its stable per-record id as `closed` or `open`. `PASS` SHALL require every prior id `closed` with zero new findings. An `open` prior id SHALL be repeated by exactly one finding that names that id; a `closed` id MUST NOT be named by a finding. A missing, duplicate, or unknown confirmation SHALL fail the review as invalid output and MUST write no `PASS`.

#### Scenario: PASS closes every prior finding

- **WHEN** the verdict confirms each prior id `closed` and reports no new P0/P1
- **THEN** the review writes a `PASS` for the reviewed digest and publishes committed task approvals only for task or section scope

#### Scenario: Open prior finding stays actionable

- **WHEN** one prior id is `open`
- **THEN** the verdict is `FINDINGS` and exactly one finding names that id with its severity, evidence, and fix

#### Scenario: Missing confirmation is invalid

- **WHEN** the verdict omits one prior id or names an unknown or duplicate id
- **THEN** the review settles as an `ERROR` with invalid output and writes no `PASS`

#### Scenario: Closed finding is not reported again

- **WHEN** the verdict marks a prior id `closed` and a finding still names that id
- **THEN** the verdict is invalid output

### Requirement: Review unit thread continuity

The engine SHALL persist one native reviewer child per review unit, reviewer identity, and owning root session. The unit key identifies the change and whole phase, task id, or section key. Later rounds of that unit SHALL serialize on its usable child, resume its `codex-cli` thread, and add a turn to its catalog row. Different units MAY run in parallel. Full and focused integration rounds SHALL use the same continuity rules.

#### Scenario: Same unit resumes the thread

- **WHEN** a unit is reviewed again after `FINDINGS` and its unit child is usable
- **THEN** the engine continues the same child, the prompt carries the unit key, and the provider resumes the prior thread

#### Scenario: Different unit starts a thread

- **WHEN** the review unit key differs
- **THEN** a different child and thread are used and no other unit's conversation is resumed

#### Scenario: Task round returns the fixes

- **WHEN** a task or section unit is re-reviewed
- **THEN** the prompt carries the complete prior-finding inventory and the diff from the reviewed tree when the focused task or section rules apply

#### Scenario: Whole-scope round is full

- **WHEN** `spec-review` re-runs or an integration round lacks an eligible focused comparison
- **THEN** the reviewer receives the full prompt for its phase under the same unit key

#### Scenario: Focused integration continues the unit

- **WHEN** an integration round has an eligible focused comparison and its unit child is usable
- **THEN** the engine delivers the diff prompt to that child and resumes its thread

#### Scenario: Missing entry starts a fresh thread

- **WHEN** a unit's role store entry is absent or unusable
- **THEN** a fresh thread starts for the unit and root, the engine adds or replaces the entry, and the round does not claim the prior conversation
- **AND** recovery reuses the matching catalog child or allocates an unused child name to avoid a durable catalog-name collision

#### Scenario: Shipped reviewer starts a fresh thread

- **WHEN** the first shipped review round of a unit runs
- **THEN** it creates the unit child and its thread, and later rounds resume them

#### Scenario: Settled attempt names its thread

- **WHEN** a review attempt settles with role-child or thread evidence
- **THEN** the local record may name it and the portable approval is unchanged

#### Scenario: Thread entry is durable at settlement

- **WHEN** a review unit child is created or continued and the attempt settles
- **THEN** its store entry, including the validated child-to-thread mapping, is merged into `.dsh/workflows/review-roles.json` before the snapshot is discarded
- **AND** the workspace-local store contains only the child id, name, cwd, owning root, reviewer fingerprint, and validated thread entry, with no prompt text or credentials

#### Scenario: Second round reuses one child

- **WHEN** the same review unit reviews again in a later round
- **THEN** the child Session id is unchanged and no new subagent row is created

#### Scenario: Snapshot cleanup keeps the thread

- **WHEN** a round settles and its disposable checkout is removed
- **THEN** the next round for that unit restores the stored thread entry into its checkout and resumes the same Codex thread

#### Scenario: Reviewer change starts a fresh child

- **WHEN** the effective reviewer provider, model, or effort differs from the stored fingerprint
- **THEN** a fresh unit child starts, its store entry is replaced or added, and the record names the configuration that actually ran

#### Scenario: Different root session gets its own child

- **WHEN** another root session reviews the same unit
- **THEN** it starts or reuses a child under its own root and never continues another root's child

#### Scenario: Live continuation failure fails the round

- **WHEN** continuation on a live reviewer child fails
- **THEN** the round fails without silently starting another child

## ADDED Requirements

### Requirement: Focused integration re-review

A due `integration-review` SHALL use a focused prompt when its latest authoritative `PASS` or `FINDINGS` is at a different digest, covers the same frozen plan, and yields a complete diff from its reviewed tree to the current frozen tree within all existing bounds. Otherwise the round SHALL be full. The prior verdict supplies context only. A focused `PASS` MUST bind the new digest, close every prior finding, and contain zero findings.

#### Scenario: Small edit after a clean PASS

- **WHEN** a code edit makes a clean integration `PASS` stale and its tree-to-tree diff fits all bounds
- **THEN** the reviewer receives both tree IDs, all changed paths, the complete patch, the new digest, and an empty prior inventory
- **AND** the gate still requires the reviewer’s verdict for the new digest, including `previous: []` for a focused `PASS`

#### Scenario: Stored findings are confirmed in full

- **WHEN** the eligible integration record contains findings, including observations attached to a prior `PASS`
- **THEN** the prompt lists every prior ID, severity, title, evidence, and fix, and directs the reviewer to examine the diff, the frozen plan, and affected behavior
- **AND** an inventory exceeding the existing hard limit settles as `ERROR` without dropping findings or writing `PASS`

#### Scenario: An open or new finding prevents focused PASS

- **WHEN** a focused integration verdict claims `PASS` with an open prior ID or any finding, including a P1
- **THEN** the executor rejects the verdict as invalid output and writes no `PASS`

#### Scenario: First round or unusable baseline receives a full review

- **WHEN** there is no prior record, its latest verdict is `ERROR`, its identity or contents fail validation, either frozen tree is unavailable, or Git cannot read the comparison
- **THEN** the reviewer receives the ordinary full integration prompt without focused sections or a partial patch

#### Scenario: Large diff receives a full review

- **WHEN** the changed-path list would exceed 200 paths or the patch would exceed 400 lines or 32 KiB
- **THEN** the reviewer receives the full integration prompt even if the bounded portion could be rendered

#### Scenario: A plan edit changes the review scope

- **WHEN** the current frozen plan digest combined with the prior reviewed tree does not reproduce the prior verdict digest
- **THEN** the reviewer receives the full integration prompt, including when the worktree patch is empty

#### Scenario: A later edit makes the focused verdict stale

- **WHEN** another reviewed input changes after the focused integration snapshot was captured
- **THEN** the verdict binds only the captured digest, and a stale `PASS` cannot satisfy the agent archive gate for a complete, non-empty plan
