# Spec Delta

## ADDED Requirements

### Requirement: Laser focus

The existing always-on working contract SHALL direct the agent to select the smallest set of
authorized changes that uses available capacity, keep that selected set stable through delivery,
and release verified results when authorized. It MUST NOT impose a fixed single-change limit,
rotate unfinished changes merely to occupy capacity, or relax owner priorities, review
obligations, gates, publication authorization, or the prompt budget.

#### Scenario: Capacity supports several changes

- **WHEN** ten authorized changes are ready and available capacity productively supports four changes in parallel
- **THEN** the guidance favors selecting four changes and keeping those same four in focus through delivery
- **AND** the remaining changes stay outside the selected set and may receive temporary assignments when spare capacity cannot help the selected set

#### Scenario: One change saturates capacity

- **WHEN** two authorized changes are ready, the first already has enough independent ready tasks to use all available capacity, and no other capacity is free
- **THEN** the guidance favors selecting only the first change
- **AND** does not add the second change merely to match the number of available executors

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

### Requirement: Productive use of available capacity

The always-on working contract SHALL direct productive use of all available compatible capacity,
prioritizing the selected changes. If a resource cannot advance them, assign it temporarily to
ready, authorized work and return it at the first safe handoff when they can use it again. Preserve
owner authority, reservations, review obligations, verification boundaries, gates, publication
authorization and the prompt budget; never require artificial work, duplicate checks or review
cancellation.

#### Scenario: Partial capacity is available

- **WHEN** the selected changes can use five of eight available workers and three compatible authorized tasks are ready elsewhere
- **THEN** the guidance directs all five workers toward the selected set
- **AND** directs the remaining three toward useful temporary work
- **AND** preserves the selected changes

#### Scenario: A long check is running

- **WHEN** a long verification job is running and independent compatible work remains ready
- **THEN** the guidance directs that work to continue alongside the job
- **AND** preserves the pinned revision and original job handle

#### Scenario: Selected work becomes runnable again

- **WHEN** temporary work occupies a resource that can now advance the selected set
- **THEN** the guidance directs its return at the first safe handoff, not while it is busy with an active review
- **AND** preserves temporary progress and outstanding obligations

#### Scenario: Additional capacity becomes available repeatedly

- **WHEN** temporary work remains unfinished and spare capacity returns
- **THEN** the guidance favors resuming compatible existing work before starting another unrelated change

#### Scenario: No useful compatible work exists

- **WHEN** a resource has no ready, authorized and compatible assignment
- **THEN** the guidance permits the resource to remain idle
- **AND** does not direct speculative work or repeated checks

#### Scenario: A resource is reserved or incompatible

- **WHEN** reassignment would consume required review headroom, invalidate verification evidence or conflict with a running operation
- **THEN** the guidance preserves the reservation or exclusion

#### Scenario: An active review holds capacity

- **WHEN** the selected set could use capacity occupied by a valid review
- **THEN** the guidance preserves the review and does not interrupt it
- **AND** directs return of that capacity at the first safe handoff after the review finishes

### Requirement: Avoidable idle time

The working-principles guidance SHALL identify avoidable idle time as an anti-pattern whenever an
available resource can safely advance ready, authorized work. It SHALL apply restrictions only to
the affected resources and activities; waiting for one operation MUST NOT justify leaving other
compatible capacity unused. Preserve reservations, ownership, review obligations, verification
boundaries, gates and publication authorization; never require artificial work or duplicate
checks.

#### Scenario: Avoidable idle capacity

- **WHEN** an available resource can advance ready, authorized and compatible work
- **THEN** the guidance directs its productive assignment
- **AND** identifies leaving it idle as an anti-pattern

#### Scenario: A restriction affects only part of the work

- **WHEN** a dependency, pending operation or resource restriction prevents some activities while others remain compatible
- **THEN** the guidance preserves the restriction
- **AND** directs available capacity toward unaffected work

#### Scenario: No productive assignment exists

- **WHEN** all remaining work is blocked, incompatible, unauthorized or already adequately staffed
- **THEN** the guidance permits unused capacity
- **AND** requires reassessment when conditions change
- **AND** requires no artificial work or duplicate execution
