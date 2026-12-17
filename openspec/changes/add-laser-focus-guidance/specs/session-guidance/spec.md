# Spec Delta

## ADDED Requirements

### Requirement: Laser focus

The existing always-on working contract SHALL direct the agent to select work according to
available capacity, keep the smallest selected set of authorized changes stable through delivery,
and release verified results when authorized. It MUST NOT impose a fixed single-change limit,
rotate unfinished changes merely to occupy capacity, or relax owner priorities, review
obligations, gates, publication authorization, or the prompt budget.

#### Scenario: Capacity supports several changes

- **WHEN** ten authorized changes are ready and available capacity supports four
- **THEN** the guidance favors selecting four changes and keeping those same four in focus through delivery
- **AND** the remaining changes stay queued

#### Scenario: Checkpoint reassessment

- **WHEN** a checkpoint reassesses independent lanes and bottlenecks
- **THEN** the guidance favors improving execution within the selected set
- **AND** reassessment alone does not justify rotating unfinished changes

#### Scenario: A selected change reaches delivery

- **WHEN** one selected change is independently ready for delivery
- **THEN** the guidance favors prompt release when authorized
- **AND** available capacity is redirected toward the remaining selected changes

#### Scenario: An external dependency blocks one change

- **WHEN** a selected change is externally blocked and other selected changes can advance
- **THEN** the guidance favors advancing those other selected changes

#### Scenario: The entire selected set is blocked

- **WHEN** a verified external dependency prevents all authorized progress across the selected set
- **THEN** the guidance permits temporary work on another authorized item
- **AND** preserves verified progress and outstanding obligations
- **AND** directs a return when the selected work can resume

#### Scenario: Reviews are already due

- **WHEN** review obligations exist inside or outside the selected set
- **THEN** existing dispatch and coverage rules remain in force
- **AND** valid reviews are never cancelled merely to rearrange priorities

#### Scenario: Publication requires authorization

- **WHEN** a selected change passes its required delivery gates
- **THEN** the guidance favors prompt release when authorized
- **AND** grants no publication permission by itself
