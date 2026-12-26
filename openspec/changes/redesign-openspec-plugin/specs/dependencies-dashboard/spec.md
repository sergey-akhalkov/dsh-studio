## MODIFIED Requirements

### Requirement: Single dependency inventory

The system SHALL maintain one committed inventory listing every third-party upstream the setup relies on, with the value the repository pins or a statement that nothing is pinned, the document that owns that value, the plugin or feature that uses it (`usedBy`), the upstream source, an optional compatibility range, an update class, and the command or edit that refreshes it. A row SHALL declare one of the shapes: release, commit, fork, range, or presence. `usedBy` SHALL be a non-empty display label and MUST NOT replace the owning document in the pin-agreement check. OpenSpec SHALL have an unpinned plugin-managed runtime presence row rather than a removed vendored-asset pin or global npm prerequisite row.

#### Scenario: Unpinned prerequisite

- **WHEN** a prerequisite is documented but carries no version
- **THEN** its row records that nothing is pinned and names the document that documents the command
- **AND** it names the plugin or feature that uses the command through `usedBy`

#### Scenario: One row per upstream

- **WHEN** two records come from one upstream
- **THEN** both rows name that one upstream and neither restates a value the other row owns
- **AND** removed OpenSpec skill assets do not require a separate inventory record

#### Scenario: UsedBy required

- **WHEN** a row omits or blanks `usedBy`
- **THEN** the inventory is rejected naming the row and the field

#### Scenario: UsedBy is not the owner

- **WHEN** a row is displayed in the table and the prompt
- **THEN** the used-by label comes from the row and the pin owner remains the owning document

#### Scenario: OpenSpec runtime ownership

- **WHEN** the inventory describes OpenSpec
- **THEN** it records no repository-pinned CLI version and names the runtime-management documentation as owner
- **AND** it identifies the OpenSpec plugin as the consumer and the official standalone distribution as the runtime source

### Requirement: Pin agreement validation

Repository validation SHALL read every owning document and fail when a row's value disagrees with its
owning document or when a fork row disagrees with its NOTICE. It MUST run without network access and
MUST name the disagreeing row. The private managed OpenSpec runtime MUST be represented as unpinned rather than
checked against removed vendored skill assets or the machine's global npm installation.

#### Scenario: Agreement

- **WHEN** validation runs offline and every row matches its owning document
- **THEN** validation passes without contacting any upstream

#### Scenario: Disagreement

- **WHEN** a row's value differs from the document that owns it, including an installer-owned or package-owned pin
- **THEN** validation fails and names the row, the owning document, and both values

#### Scenario: Fork drift

- **WHEN** a NOTICE declares an upstream version or a bundled runtime dependency that differs from its fork row
- **THEN** validation fails and names the fork row

#### Scenario: Installer API version drift

- **WHEN** only the installer's `$ApiVersion` differs from `$ToolVersion` and the inventory pin
- **THEN** validation fails and names `$ApiVersion`, `$ToolVersion`, and the installer-owned row

#### Scenario: Registry identity

- **WHEN** a row matched to a production dependency, an `@` defaults pin, a `==` or installer PyPI pin, or the installer's tool install claims another registry
- **THEN** validation fails and names the row, its registry, and the expected one

#### Scenario: Documented command drift

- **WHEN** the OpenSpec runtime row claims a repository-pinned version although its owning document defines automatic latest-stable private-cache management
- **THEN** validation fails and names the row and its owning document
- **AND** validation does not require or compare a removed vendored OpenSpec asset version or a globally installed npm version

### Requirement: Explore prompt handoff

The dashboard's one primary action SHALL append a single `/dsh-openspec-explore` prompt for the selected update rows to the current session's composer, without submitting it or changing any row state. The prompt SHALL name each row's current and target value, latest value when different, and used-by label, and SHALL ask the agent to discuss first and not edit files or create a change. The prompt SHALL be previewable and copyable without a live session.

#### Scenario: Prompt content

- **WHEN** the user activates the primary action with selected update rows
- **THEN** one prompt lists each selected row with its current value, target value, latest value when different, and used-by label
- **AND** the prompt starts with `/dsh-openspec-explore` and ends with a request to discuss first and not edit files or create a change

#### Scenario: Composer append

- **WHEN** the composer already holds text
- **THEN** the prompt is appended after that text and the existing text and reference chips are preserved
- **AND** the composer is not submitted

#### Scenario: No live session

- **WHEN** no live session resolves
- **THEN** the primary action is disabled with the reason and the prompt stays copyable

#### Scenario: Session disappears

- **WHEN** the session is no longer live at write time
- **THEN** no draft is written, the page states that a live session is required, and no row changes state

#### Scenario: No state change

- **WHEN** the prompt is handed off and no further check completes
- **THEN** every row keeps its previous state, no pin is written, nothing is installed, and the page states that the release has to be installed first

#### Scenario: Decision assessment

- **WHEN** the user activates the assessment action on a release row that requires a decision
- **THEN** one assessment draft naming that row and release is appended to the composer and nothing is updated

#### Scenario: Preview and copy

- **WHEN** the user opens the prompt preview
- **THEN** it shows the same text that the primary action writes
- **AND** the Copy action copies it, or selects it with a stated next action when the clipboard is unavailable

## ADDED Requirements

### Requirement: OpenSpec managed runtime observation

The OpenSpec presence row SHALL observe the plugin's selected runtime and report its availability, source, and version when known. It MUST appear in Environment without an update checkbox or repository pin target. An ambient global CLI MUST NOT substitute for an unavailable managed selection.

#### Scenario: Private runtime ready

- **WHEN** the runtime manager reports a validated cached selection
- **THEN** the Environment item reports it as available with its observed version and plugin-managed source
- **AND** that observed version is not treated as a repository pin

#### Scenario: Explicit override ready

- **WHEN** the runtime manager selects a validated explicit executable
- **THEN** the item reports its observed version and externally managed override source
- **AND** it does not describe that executable as automatically updated by the plugin

#### Scenario: Global CLI exists without a managed selection

- **WHEN** no usable runtime is selected but the machine has a global npm OpenSpec installation
- **THEN** the item reports the selected runtime as unavailable with the manager's state and guidance
- **AND** it does not report the private runtime ready merely because the global command exists

#### Scenario: Runtime observation is indeterminate

- **WHEN** selected-runtime status cannot be obtained within the dashboard's existing check bounds
- **THEN** the item reports could not check rather than guessing presence from ambient PATH
- **AND** unrelated rows retain their independently determined results

#### Scenario: Failed update retains usability

- **WHEN** runtime refresh has failed but a last-good selection remains usable
- **THEN** the item reports runtime availability and exposes the update warning separately

### Requirement: Dashboard observation does not manage OpenSpec

Dashboard reads, checks, refreshes, and composer handoffs SHALL NOT install or update OpenSpec, alter runtime selection, mutate PATH, or initialize projects. The runtime manager's independent lifecycle MUST remain distinct from dashboard checking. Unrelated row checks and their existing budgets MUST remain unchanged.

#### Scenario: Dashboard refresh

- **WHEN** the user refreshes the dependency dashboard
- **THEN** it observes the available runtime state without triggering a runtime download or update check

#### Scenario: Runtime changes independently

- **WHEN** the runtime manager activates a new version without a bundle release
- **THEN** the next dashboard check reports the new observed runtime state
- **AND** no inventory pin edit or setup release is required for that observation

#### Scenario: Runtime detail guidance

- **WHEN** the user expands the OpenSpec Environment item
- **THEN** it explains private runtime ownership, automatic refresh, and applicable recovery or override guidance
- **AND** it offers no dashboard installation action or instruction to repair persistent user PATH
