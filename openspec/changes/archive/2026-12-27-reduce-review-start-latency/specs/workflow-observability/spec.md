# Spec Delta

## ADDED Requirements

### Requirement: Read-only review cycle projection

The existing Workflows read surface SHALL project each review step's measured phase durations, selected `reviewMode`, and applicable `fallbackReason` from its authenticated run when available. Unverified run data MUST supply no review-cycle diagnostics. The projection MUST preserve the review unit's identity and report unavailable measurements as unknown without changing review state.

#### Scenario: Starting review exposes its input mode

- **WHEN** input preparation selects a frozen snapshot or guarded live inputs before a verdict is published
- **THEN** the Workflows review surface shows `snapshot` or `live` and the live fallback's single category when applicable

#### Scenario: Completed review exposes measured durations

- **WHEN** the owner opens a completed review with measured phase boundaries
- **THEN** the run detail shows the same available phase durations as `workflows status`, including admission, preparation, activation, reviewer execution, and post-verdict completion

#### Scenario: Missing activation remains unknown

- **WHEN** a review has a verdict timestamp but no confirmed activation timestamp
- **THEN** the activation-dependent durations display as unknown and the independently measured intervals remain available

#### Scenario: Completion remains outstanding

- **WHEN** a stored verdict exists and the deterministic coverage step has not settled
- **THEN** the surface distinguishes the published verdict from the unfinished completion and reports the missing settlement intervals as unknown

#### Scenario: Legacy or pruned run lacks measurements

- **WHEN** a retained review record has no accessible authenticated run with phase information
- **THEN** the existing review history remains readable without fabricated measurements, mode, or fallback category

#### Scenario: Authenticated run supplies detail and history

- **WHEN** the run detail and review history routes read a signed run for the matching workspace, session, and review unit
- **THEN** both expose the same verified mode, applicable category, and measured durations for that step

#### Scenario: A run modified after signing cannot supply measurements

- **WHEN** a run file's timestamps, mode, or fallback category change after signing and the owner refreshes run detail or review history
- **THEN** neither response exposes diagnostic values from the modified file, even with a warm history cache
- **AND** independently valid review history remains readable with unavailable intervals reported as unknown

#### Scenario: Multiple review steps retain separate data

- **WHEN** one run contains review steps for different review units
- **THEN** each projected review uses only the timestamps, input mode, and fallback category belonging to its own step

#### Scenario: Status follows the executing review step

- **WHEN** one run has an earlier completed review step and a later open or blocked review step
- **THEN** `workflows status` and the review surface report the executed step's mode, category, and measured intervals, both before and after a later restart

#### Scenario: Different reviewed unit cannot borrow diagnostics

- **WHEN** a review row or status refers to another task, section, covered set, definition, session, or change than the authenticated run's signed context
- **THEN** that row supplies no mode, category, or durations from the mismatched run

#### Scenario: Diagnostic fields remain bounded

- **WHEN** the surface renders review-cycle diagnostics from a run whose underlying operations encountered errors
- **THEN** those diagnostics expose only measured durations, the selected mode, the documented category, and fixed explanatory text without raw errors, prompts, finding text, diffs, secrets, or machine paths

#### Scenario: Reading diagnostics is inert

- **WHEN** the owner opens or refreshes review-cycle details
- **THEN** the existing read path returns the available values without starting a reviewer, advancing a run, writing an approval, steering an agent, or blocking a turn

#### Scenario: Both signed read routes and status agree

- **WHEN** the run detail route, live review feed route, and status read a signed review run for the requested session and workspace
- **THEN** they expose the same verified mode, applicable category, and measured durations for the executing step
- **AND** modifying the signed run removes those diagnostic values from both routes while valid review history remains readable with unknown intervals

## MODIFIED Requirements

### Requirement: Review panel rows

The popover SHALL list the visible reviews newest-first by run start time, including due units. Each
row SHALL name the unit or task under review on its first line, falling back to the review type when
that label is absent, and the change plus the review type on a second muted line, plus a status chip
for running, waiting, due, `PASS`, `FINDINGS`, or `ERROR`. Expanding a settled row SHALL show the
verdict summary, finding count, and repeated finding classes. A starting, live, or settled review row SHALL expose its available review mode, fallback category, and measured phase durations through the existing read-only details.

#### Scenario: A settled review shows its verdict

- **WHEN** the owner expands a settled `FINDINGS` row with two findings
- **THEN** the expanded region shows the verdict summary with two findings and the repeated finding classes

#### Scenario: A due row keeps its start command

- **WHEN** the session has one unstarted due review
- **THEN** the panel lists it with its explicit start action, and the header counts it as open work

#### Scenario: Two phases of one run stay distinct

- **WHEN** one workflow run settles a spec review and an integration review, and the host restarts
- **THEN** both rows survive the restart, each ordered by its own run start time, and dismissing one does not hide the other

#### Scenario: Live fallback is visible before a verdict

- **WHEN** a starting or running review has selected live inputs because snapshot preparation failed
- **THEN** the row details show `live`, the recorded category, and the measured intervals already available, without waiting for settlement

#### Scenario: Frozen review retains its mode after settlement

- **WHEN** a review prepared a frozen snapshot and later published a verdict
- **THEN** its settled row details show `snapshot`, no fallback category, and its available phase durations alongside the existing verdict details

#### Scenario: Waiting and due rows do not borrow measurements

- **WHEN** an unstarted due unit or a waiting run has no activation of its own
- **THEN** its row does not present another run's activation, input mode, or measured reviewer duration as its own
