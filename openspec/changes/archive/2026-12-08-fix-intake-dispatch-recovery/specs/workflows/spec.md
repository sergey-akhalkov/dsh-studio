## ADDED Requirements

### Requirement: Retryable owned dispatch

A workflow step that dispatches a tool call SHALL keep the step open and the run alive when the turn
stop signal is already aborted before the dispatch, because no command ran. The step MUST record the
bounded reason and its attempt count, and MUST NOT carry tool evidence. The same retryable state
applies when the host cancels a started call and returns its `ABORTED` result, or its sandbox failed
before the command ran (`sandbox.runnerFailed` or a structured `SANDBOX_UNAVAILABLE` error with no
shell value), leaving no command outcome; only a confirmed plain non-zero exit is terminal.

#### Scenario: The turn stops before the dispatch

- **WHEN** a tool step advances while the turn stop signal is already aborted
- **THEN** no tool call is dispatched, the step stays open with one more attempt, and the run keeps
  its status so the next turn close retries it

#### Scenario: The stop cancels the started call

- **WHEN** the turn stops after a tool call started and the host returns its `ABORTED` result with
  no exit code
- **THEN** the step stays open with no attempt bump, the run keeps its status, and the next close
  retries the command once

#### Scenario: A sandbox runner failure is not a command exit

- **WHEN** the shell result reports `sandbox.runnerFailed` with a synthetic numeric code during a
  turn stop
- **THEN** the step stays open with no attempt bump and no confirmed exit evidence, and the next
  close retries the command

#### Scenario: A live sandbox runner failure is retryable

- **WHEN** the sandbox runner fails before the command body runs and the turn is live, whether the
  result carries `sandbox.runnerFailed` or only the structured `SANDBOX_UNAVAILABLE` error
- **THEN** the step stays open with one more attempt and no evidence, the run stays running, and the
  next close retries the command

#### Scenario: A command that ran fails

- **WHEN** the dispatched command exits non-zero
- **THEN** the step and the run are failed exactly as before, even if a cancel arrives after the
  result

#### Scenario: The attempt bound is reached

- **WHEN** the intake's owned dispatch keeps being refused before start
- **THEN** the step stays open naming the agent's own `openspec new change <name>` call as the
  remedy, and the gate allows that call

### Requirement: Intake step is satisfied by the agent's own call

An intake step SHALL verify its declared evidence before dispatching, and MUST settle done without a
second dispatch when that evidence already passes. The command matcher MUST accept the bare command,
one `rtk` wrapper, and one `pnpm exec` wrapper as the same match.

#### Scenario: The agent already ran the command

- **WHEN** the create-change step's evidence already passes, in the bare or `pnpm exec` form
- **THEN** the step settles done, no second `openspec new change` runs, and the flow continues

## MODIFIED Requirements

### Requirement: Change-intake ordering

The `change-intake` run SHALL write drafts under `.dsh/workflows/drafts/<name>/`, complete
`create-change` from its owned call or from the agent's own matching `openspec new change <name>`
call while the run waits on that step, and require the created `.openspec.yaml` in both cases. It
SHALL run `openspec validate <name> --strict` only in `spec`, after `create-change`. It MUST NOT
create the change directory before `create-change` and MUST NOT create a change outside its own
creation step.

#### Scenario: Intake order is enforced

- **WHEN** a `change-intake` run starts
- **THEN** requirements precedes architecture, architecture precedes interface, and interface precedes create-change

#### Scenario: Create-change does not validate

- **WHEN** `create-change` completes
- **THEN** it does not run strict validation; the spec step runs it after the four artifacts exist

#### Scenario: Strict validation fails the spec step

- **WHEN** `openspec validate auth --strict` exits non-zero in the `spec` step
- **THEN** the step stays open and the exit code is reported

#### Scenario: Drafts stay out of the change

- **WHEN** the intake run has not reached `create-change`
- **THEN** its drafts live under `.dsh/workflows/drafts/<name>/` and no `openspec/changes/<name>/` directory exists

#### Scenario: The agent creates the change

- **WHEN** the agent runs the matching command while the run waits on create-change
- **THEN** the call is allowed, the step settles from the completed call and the created file, and
  the run moves to spec

### Requirement: Pre-execute intake gate

The engine SHALL allow `openspec new change <name>` without starting or resuming a run when an authenticated completed `change-intake` run or authenticated adoption receipt exists for the name, and when the owning run's `create-change` step issues the call or the agent issues the same command while that run waits on the step. Otherwise it SHALL refuse the call and create or resume the intake run, naming its next step. A `failed` run of that name SHALL be resumable instead of starting a second run.

#### Scenario: Creation is refused

- **WHEN** the model calls `openspec new change auth` with no completed intake run
- **THEN** the call is refused, the intake run starts, and the model sees the next step

#### Scenario: Owned creation is allowed

- **WHEN** the intake run's `create-change` step calls the same command
- **THEN** the call is allowed and the run records the created change

#### Scenario: Completed intake allows creation

- **WHEN** the run for `auth` is completed and the model calls the command
- **THEN** the call is allowed and no second run starts

#### Scenario: A retry after a failure

- **WHEN** the matching run is failed and the command is retried
- **THEN** the gate resumes that run and denies the call, and no second run is created
