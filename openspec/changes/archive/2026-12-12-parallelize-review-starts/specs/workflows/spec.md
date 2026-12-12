## ADDED Requirements

### Requirement: Batch review start

The `workflows` model tool's `start` action SHALL accept `all: true` and SHALL then start every due
review unit of the calling workspace. A request that also carries `definitionId`, `change`, `task`,
or `section` MUST be refused and start nothing. Every selected unit's start SHALL be issued before
any is awaited. A unit that is live, or that another live unit covers, MUST NOT start a second
reviewer, and each unit SHALL keep the existing explicit-start path.

#### Scenario: Several due units start concurrently

- **WHEN** the workspace has several due review units of different review definitions and the model calls `start` with `all: true`
- **THEN** every selected unit's start is issued before any start is awaited, and each unit progresses under its own explicit-start path

#### Scenario: Mixed fields are refused

- **WHEN** a `start` request carries `all: true` together with a `definitionId`, `change`, `task`, or `section`
- **THEN** the tool refuses the request and starts no reviewer

#### Scenario: No due units

- **WHEN** the workspace has no due review unit
- **THEN** the call succeeds and its text states that there are no due review units

#### Scenario: A live unit is not started twice

- **WHEN** a selected unit already has a live review, or another live unit covers it
- **THEN** the batch reports that unit as live or covered and starts no second reviewer

#### Scenario: A high-risk definition is not bypassed

- **WHEN** a selected definition declares a high risk start that needs a direct user yes
- **THEN** the batch reports that unit as refused and starts no run for it

#### Scenario: A definition that refuses model starts is not started

- **WHEN** a selected definition refuses a model start
- **THEN** the batch reports that unit as refused and starts no run for it

### Requirement: Batch review start report

The batch form SHALL report one line per selected unit naming the change, the definition, the unit,
and the outcome, preceded by the started, refused, and already-live counts. The report MUST be
bounded by a fixed number of unit lines and line length, with a remainder line. One unit's failure
MUST be that unit's refusal line and MUST NOT fail the call; only a schema misuse fails it.

#### Scenario: The report is bounded

- **WHEN** the batch selects more units than the report bound
- **THEN** the text carries the bounded number of unit lines and a remainder line naming the rest

#### Scenario: One unit fails without failing the call

- **WHEN** one selected unit's start throws
- **THEN** its line reports the bounded refusal reason and the other selected units still start

#### Scenario: Schema misuse fails the call

- **WHEN** the request mixes the batch marker with a named definition or a selector
- **THEN** the tool returns its refusal and no unit starts
