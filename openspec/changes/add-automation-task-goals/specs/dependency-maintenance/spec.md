# Spec Delta

## ADDED Requirements

### Requirement: Goal creation after admission

After `dependencies_admit` returns `admitted: true`, the plugin SHALL create a goal through the Goal Service for the exact invoking session only when no current goal exists or the current goal is complete. Any active, paused, blocked, `validated-stop`, or otherwise unfinished goal MUST NOT be created, replaced, edited, cleared, or completed by the plugin.

#### Scenario: Successful admission creates one occurrence goal

- **WHEN** a target-`new` Dependencies session is admitted for one repository occurrence
- **THEN** the plugin creates one active, armed goal naming that repository task and occurrence

#### Scenario: Refused admission creates no goal

- **WHEN** `dependencies_admit` returns `admitted: false` for any refusal reason
- **THEN** no goal is created, adopted, or left for the refused occurrence

#### Scenario: Foreign or owner-controlled goal is untouched

- **WHEN** the session already has an active, paused, blocked, or validated-stop goal before admission succeeds
- **THEN** admission and maintenance do not replace, edit, clear, or complete that goal
- **AND** no second goal is created

### Requirement: Occurrence goal objective and bootstrap marker

A newly created occurrence goal objective SHALL identify the repository task and admitted occurrence (`repository`, `occurrenceKey`, and scheduled instant), require following returned admission instructions, and require a truthful `dependencies_finish` outcome before completion. The packaged bootstrap prompt SHALL retain only the bootstrap instruction, preserve existing ownership framing, and include `<!-- dsh-studio:goal-deferred -->`.

#### Scenario: Goal objective names the admitted work

- **WHEN** admission succeeds for one occurrence
- **THEN** the created goal objective names the repository task and occurrence
- **AND** it requires a truthful `dependencies_finish` outcome before the goal is complete

#### Scenario: Bootstrap prompt reconciles to the deferred marker

- **WHEN** an existing Dependencies-owned Schedule task is reconciled after upgrade
- **THEN** its stored prompt updates to the packaged bootstrap prompt carrying `<!-- dsh-studio:goal-deferred -->`

### Requirement: Admission and goal failure containment

A refused admission SHALL leave no goal for the refused occurrence. A Goal Service or exact-session lookup failure after `admitted: true` SHALL be logged without revoking admission, and the maintenance instructions SHALL still be returned.

#### Scenario: Goal service failure does not revoke admission

- **WHEN** the Goal Service or exact session lookup is unavailable or goal creation throws after admission recorded `started`
- **THEN** the failure is logged, admission remains successful, and the maintenance instructions are still returned

#### Scenario: Replayed admission creates no goal or second start

- **WHEN** an already recorded occurrence is presented for admission again
- **THEN** admission is refused and no goal is created for the replay

### Requirement: Occurrence survives continuable goal turns

A `started` occurrence SHALL remain `started` across a normal or technical `turn/end` while the session's matching goal has phase `active`, or phase `blocked` with reason `validated-stop` while waiting for the user. A foreign goal MUST NOT be treated as the matching goal.

#### Scenario: Normal turn end preserves an active occurrence

- **WHEN** an admitted occurrence has a matching active goal and its first turn ends normally
- **THEN** the occurrence remains `started` and the standard goal round can continue it

#### Scenario: Technical stop preserves continuation

- **WHEN** the turn ends from `max-tokens`, provider error, or a technical abort while the matching goal remains recoverable
- **THEN** the occurrence remains `started` and goal-loop recovery continues the same occurrence

#### Scenario: Validated stop waits without losing the occurrence

- **WHEN** the matching goal becomes `blocked` with `validated-stop` while the occurrence is started
- **THEN** the occurrence stays `started` while the goal waits for the user
- **AND** an owner resume that leads to `dependencies_finish` can record the same occurrence

### Requirement: Terminal stop interrupts occurrence

An owner Stop, owner pause, clear, terminal round limit, or matching-goal completion without a recorded `dependencies_finish` SHALL transition a still-started occurrence to `unknown` with reason `interrupted`. A later Schedule delivery MUST NOT resume, replace, or clear an owner-stopped goal or rerun the interrupted occurrence.

#### Scenario: Owner Stop or pause interrupts without a finish

- **WHEN** the owner stops the run or pauses or clears the goal before `dependencies_finish` records an outcome
- **THEN** the still-started occurrence becomes `unknown` with reason `interrupted`
- **AND** a later Schedule delivery does not resume that goal or rerun the occurrence

#### Scenario: Completion without finish is interrupted

- **WHEN** the matching goal becomes `complete` or is cleared while the occurrence is still `started`
- **THEN** the occurrence becomes `unknown` with reason `interrupted` and no success is fabricated

### Requirement: Restart recovery keeps the same occurrence

On Host startup or reconciliation, a `started` occurrence from a previous Host process whose session has a persisted matching goal in phase `active` or `blocked` with `validated-stop` SHALL remain `started`. The resumed standard goal round SHALL record `dependencies_finish` for that same occurrence once, without a second admission or start. A started occurrence without a recoverable matching goal SHALL become `unknown` with reason `interrupted`.

#### Scenario: Restart during admitted work resumes and finishes

- **WHEN** the Host restarts after admission and before `dependencies_finish` while the session retains the matching active goal
- **THEN** reconciliation keeps the occurrence `started`
- **AND** the resumed goal round records one truthful `dependencies_finish` outcome for the same occurrence

#### Scenario: Restart after terminal owner stop stays interrupted

- **WHEN** the Host restarts with a started occurrence whose goal is paused, cleared, complete, or otherwise not recoverable
- **THEN** reconciliation records the occurrence `unknown` with reason `interrupted`

#### Scenario: No second admission on recovery

- **WHEN** restart recovery resumes the occurrence goal
- **THEN** `dependencies_admit` refuses a replay and no second start or duplicate maintenance work begins

### Requirement: Truthful finish outcome under standard goal round

`dependencies_finish` SHALL keep its outcome contract for `completed`, `failed`, `blocked`, and `skipped`, including links, summary, and blocker. Any recorded outcome satisfies the occurrence objective; the standard next goal round closes the goal after verifying that recorded outcome. A `recorded: false` result or a still-started occurrence does not satisfy completion.

#### Scenario: Recorded non-success outcome satisfies the occurrence goal

- **WHEN** `dependencies_finish` records `failed`, `blocked`, or `skipped` with its details
- **THEN** the next standard goal round may complete the goal because the occurrence has a truthful recorded outcome

#### Scenario: Recorded false finish leaves work open

- **WHEN** `dependencies_finish` returns `recorded: false`
- **THEN** the occurrence and goal remain open for repair or an explicit stop; no success is fabricated

### Requirement: No completion shortcut in Dependencies

The plugin MUST NOT call Goal Service `complete` or `clear` as a completion shortcut and MUST NOT close a foreign goal. Completion remains a standard goal-round action after the recorded outcome and turn end.

#### Scenario: Finish does not bypass goal authority

- **WHEN** the model calls `dependencies_finish` during the initial schedule turn
- **THEN** the plugin records the outcome but does not complete or clear the goal directly
- **AND** completion remains a standard goal-round action after the turn ends
