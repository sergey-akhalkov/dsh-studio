## ADDED Requirements

### Requirement: Managed execution observations

Managed checkpoint requests SHALL include bounded Host-confirmed progress, assignments and blockers. Observations MUST NOT replace the authenticated checkpoint call, wake a root, change a goal or prove a subsequent remedy.

#### Scenario: Live worker before a checkpoint

- **WHEN** a worker is confirmed before a worker_start remedy is recorded
- **THEN** the request reflects the worker but the earlier assignment cannot prove that remedy

#### Scenario: Pending assignment

- **WHEN** capacity is reserved without verified acceptance
- **THEN** the request reports no successful start

### Requirement: Bounded managed checkpoint coverage

The Host SHALL bind an immutable coverage reference to the authenticated record and digest with deterministic inline priority for live lanes and counts and digests for every remaining category. Exact private membership MUST include live overflow, queues, other blockers, unplanned work, pending attempts, recovery, handoff, assessment, review and integration. The model MUST NOT control this reference.

#### Scenario: Eight live lanes and a queue

- **WHEN** eight workers are live and a ninth lane waits
- **THEN** all eight live identities appear inline and the ninth is verified outside the array

#### Scenario: More live lanes than inline entries

- **WHEN** more than eight workers are live
- **THEN** the Host validates deterministic inline and overflow sets and refuses missing or relabelled workers

#### Scenario: Changed snapshot

- **WHEN** membership changes before close
- **THEN** both gates re-evaluate and require a fresh checkpoint if the authenticated projection no longer matches

#### Scenario: Non-capacity blockers

- **WHEN** a lane awaits a contract while other work awaits correction and integration beyond the inline bound
- **THEN** all remain independently resolvable with their actual blockers and none acquire capacity exemptions

### Requirement: Remedy continuity across membership refresh

For a membership-only refresh within one logical close, the Host SHALL bind the latest authenticated digest to the original call, sequence, digest, checkpoint and bottleneck IDs, unchanged action, target fingerprint and confirmed attempt. Both gates MUST verify current coverage and a successful start after the original call carrying both IDs. No deferral or proof may transfer to a new action.

#### Scenario: Release before close

- **WHEN** six workers run, a seventh waits at checkpoint sequence 10, a slot frees, the seventh starts with both IDs at 11 and refreshed membership is recorded at 12
- **THEN** the verified start satisfies the original remedy once, with the latest live set checked and no duplicate launch

#### Scenario: Replayed action

- **WHEN** the action, target, authority, scope or logical close changes or either digest is unverifiable
- **THEN** the old start cannot satisfy the remedy and ordinary subsequent proof is required

### Requirement: Standalone assignment continuity

The checkpoint gate SHALL verify early, late and overflow assignments against current Host authority, revision, owner, child, run, attempt, root, lane and fingerprint. The next genuine checkpoint MUST include all live assignments. A binding creates neither a checkpoint nor remedy evidence.

#### Scenario: First checkpoint adopts a live assignment

- **WHEN** the first matching checkpoint follows a verified standalone start
- **THEN** its live worker supplies lane coverage without relaunch and a later worker remedy still needs subsequent proof

#### Scenario: Changed standalone lane

- **WHEN** owner, scope, mode, root or revision changes or the child exits
- **THEN** the old binding no longer covers that lane

#### Scenario: Post-checkpoint discovery

- **WHEN** a new independent lane is confirmed between turns after a checkpoint
- **THEN** it is resolvable immediately, the prior record stays immutable and the next checkpoint must account for it

### Requirement: Managed capacity deferral

Only with Workflows owning retro and legacy automation off, the Host MAY mark a genuine `continue` as waiting. It MUST verify a pending `worker_start` for an otherwise ready queued lane, saturated compatible capacity, no useful authorized alternative, current occupants, release trigger and deadline within 60 seconds. Waiting MUST NOT satisfy a remedy, reset age, waive another obligation or establish completion.

#### Scenario: Honest saturation

- **WHEN** eight live workers occupy all writing slots and no useful action can start the ninth
- **THEN** the Host resolves the pending target through the queue reference and allows an intermediate waiting close with no fabricated action or refusal charge

#### Scenario: Release or expiry

- **WHEN** capacity frees, evidence changes or the deadline arrives
- **THEN** the deferral expires, the Host rechecks capacity locally, starts eligible work and requires fresh evidence for any further wait. Expiry alone triggers no model call

#### Scenario: Subsequent remedy evidence

- **WHEN** the queued lane actually starts after the checkpoint
- **THEN** only a successful subsequent start bound to that checkpoint and bottleneck can satisfy the remedy and release still requires observed effect

#### Scenario: Ineligible pause

- **WHEN** a model asserts saturation, another remedy is owed or useful authorized action fits
- **THEN** the ordinary remedy and age checks still apply

### Requirement: Managed completion before persistence

The Host MUST check the full linked outcome before persisting a managed `done` checkpoint even when the call omits lanes. It SHALL preserve the previous authentic record on refusal.

#### Scenario: Incomplete scope

- **WHEN** the supplied inline list is finished but a required outcome is missing or unverifiable
- **THEN** the call identifies the gap and creates no completion evidence

## MODIFIED Requirements

### Requirement: Lane plan

A checkpoint SHALL carry lanes with id, owner, nonempty scope, state `running`, `blocked` or `done` and optional `blockedBy` lane IDs. The plugin MUST reject duplicate IDs, unknown dependencies, empty scopes and excess inline entries. Remaining work SHALL include every unfinished inline and Host-verified non-inline obligation.

#### Scenario: Lane plan recorded

- **WHEN** a continue call carries two valid lanes
- **THEN** the record stores both and derives remaining work

#### Scenario: Remaining derived

- **WHEN** one lane is done, one is running and there are no other obligations
- **THEN** only the running lane remains

#### Scenario: Unknown blockedBy

- **WHEN** a dependency references no defined lane
- **THEN** the call returns a field diagnostic

#### Scenario: Duplicate lane id

- **WHEN** two lanes share an ID
- **THEN** the call returns a field diagnostic

#### Scenario: Empty scope

- **WHEN** a lane carries no scope entry
- **THEN** the call returns a field diagnostic

#### Scenario: Lane bound

- **WHEN** the inline plan exceeds eight entries
- **THEN** the call returns a field diagnostic

#### Scenario: Queued work prevents completion

- **WHEN** a queued lane remains at a done attempt
- **THEN** the checkpoint cannot establish completion and the pending lane stays visible

### Requirement: Per-lane parallel action gate

The gate SHALL require one confirmed tagged assignment per runnable non-lead lane outside resource serialization. A verified managed capacity wait defers dispatch only. A managed continuation MUST have authenticated attempt and acceptance evidence. It is never a new worker-start remedy. Ordinary starts retain the exact name or description check.

#### Scenario: One plan tag satisfies both gates

- **WHEN** a matching worker start carries exactly one `lane-tag: <change>#<n>` before or after the checkpoint
- **THEN** both gates credit that live worker for its exact lane or bound child only

#### Scenario: Ad-hoc lane uses the checkpoint tag

- **WHEN** a checkpoint lane has no plan heading
- **THEN** its assignment carries exactly one `checkpoint-lane: <checkpointId>/<laneId>` tag

#### Scenario: Two tags assign nothing

- **WHEN** the name or description carries two tags
- **THEN** the gate reports the unassigned lanes

#### Scenario: Prompt mention does not assign

- **WHEN** only the prompt mentions a tag
- **THEN** no lane is assigned

#### Scenario: Earlier start assigns at the close

- **WHEN** a pre-checkpoint worker remains live with matching fingerprint
- **THEN** the assignment counts and any outstanding worker_start still requires a subsequent start

#### Scenario: Exited worker does not assign

- **WHEN** the worker exits before close with work still runnable
- **THEN** the gate reports its unassigned lane

#### Scenario: Ad-hoc fingerprint

- **WHEN** scope or mode changes under the same ID
- **THEN** the old worker no longer matches while an unchanged lane retains its live matching worker

#### Scenario: Renamed heading does not reuse a start

- **WHEN** a heading changes fingerprint at the same position
- **THEN** the replacement is unassigned

#### Scenario: Single remaining lane still needs its worker

- **WHEN** one dispatchable non-lead lane lacks a tagged worker
- **THEN** the gate reports it
