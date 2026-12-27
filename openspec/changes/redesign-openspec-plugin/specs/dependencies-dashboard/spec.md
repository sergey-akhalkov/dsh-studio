## MODIFIED Requirements

### Requirement: Single dependency inventory

The system SHALL maintain one committed inventory listing every third-party upstream the setup relies on, with the value the repository pins or a statement that nothing is pinned, the document that owns that value, the plugin or feature that uses it (`usedBy`), the upstream source, an optional compatibility range, an update class, and the command or edit that refreshes it. A row SHALL declare one of the shapes: release, commit, fork, range, or presence. `usedBy` SHALL be a non-empty display label and MUST NOT replace the owning document in the pin-agreement check. OpenSpec SHALL have one unpinned managed-runtime presence row rather than a vendored-skill pin or global npm prerequisite row.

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
- **AND** it identifies the OpenSpec plugin as consumer and the official standalone distribution as runtime source

### Requirement: Pin agreement validation

Repository validation SHALL read every owning document and fail when a row's value disagrees with its
owning document or when a fork row disagrees with its NOTICE. It MUST run without network access and
MUST name the disagreeing row. The OpenSpec runtime row MUST be unpinned and MUST NOT be checked
against removed vendored skill assets or the machine's global npm installation. All unrelated pin,
registry, fork, and owning-document checks MUST remain in effect.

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

- **WHEN** a documented prerequisite install command names a version other than the value its inventory row owns
- **THEN** validation fails and names the command and the disagreeing row

#### Scenario: OpenSpec ownership drift

- **WHEN** the OpenSpec row claims a repository-pinned CLI version or global npm prerequisite although its owning document defines private managed-runtime behavior
- **THEN** validation fails and names the row and owning document
- **AND** validation does not compare the row against removed asset versions or a machine-installed npm version

### Requirement: Row shapes define their own comparison

Every row's check SHALL use only its shape's source: the newest stable release for a release row, the newest stable upstream release tag's ancestry for a commit row, the newest stable published upstream package version for a fork row, the running version against the declared window for a range row, and the declared installation locations for an ordinary presence row. The OpenSpec managed-runtime presence row SHALL instead observe the selected-runtime service defined by `openspec-runtime`, without ambient command lookup or release selection. When a version source publishes no stable release, the newest prerelease SHALL be used and marked. A commit row MUST NOT compare against a branch head or order by commit timestamps.

#### Scenario: Commit row ordered by ancestry

- **WHEN** a commit row's pinned commit is not the newest stable release tag's commit and that tag's commit is a strict descendant of the pin
- **THEN** the row reports an available update naming that tag

#### Scenario: Pinned commit is ahead

- **WHEN** the pinned commit is a descendant of the newest stable release tag's commit
- **THEN** the row does not report an update, and a changed branch head alone never reports one

#### Scenario: Commit histories diverge

- **WHEN** the pinned commit and the newest stable release tag's commit have diverged
- **THEN** the row reports that a decision is required, names that tag as the checked latest value, and reports no update target

#### Scenario: Range row inside the window

- **WHEN** the running version satisfies the declared window
- **THEN** the row reports current, shows the newest stable release inside the window as information, and states a newer release outside the window as a note without offering it

#### Scenario: Range row outside the window

- **WHEN** the running version is below the window's floor or at or above its ceiling
- **THEN** the row reports needs attention with the action that installs a supported runtime, and it is not selectable

#### Scenario: Range row without its release source

- **WHEN** the running version is outside the window and the release source is unreachable
- **THEN** the row reports needs attention and marks its release information unavailable, never could not check

#### Scenario: Prerelease boundary

- **WHEN** a candidate version is a prerelease of the window's ceiling, such as `25.0.0-rc.1` against `>=24.18.0 <25`
- **THEN** it does not satisfy the window unless the row declares the include mode

#### Scenario: Presence precedence

- **WHEN** one declared location for an ordinary presence row cannot be traversed and a later declared location resolves the command
- **THEN** the row reports the command as installed

#### Scenario: Installer directory ignores PATHEXT

- **WHEN** `PATHEXT` omits `.EXE` and the installer's user bin contains `hindsight-embed.exe`
- **THEN** the row reports installed from that explicit file name, while a PATH lookup still honours `PATHEXT`

#### Scenario: Presence unavailable

- **WHEN** no declared location for an ordinary presence row resolves the command and at least one cannot be traversed
- **THEN** the row reports could not check rather than absence

#### Scenario: Presence absent

- **WHEN** every declared location for an ordinary presence row is confirmed absent
- **THEN** the row reports not installed

#### Scenario: Presence found on a later check

- **WHEN** a command reported not installed is present at a declared location on the next check
- **THEN** the row reports installed, so the lookup result is the ordinary presence row's state

#### Scenario: OpenSpec uses selected runtime state

- **WHEN** the dashboard checks OpenSpec presence
- **THEN** it reads selected-runtime availability and source rather than searching ambient PATH
- **AND** it does not choose, install, or update an OpenSpec release

#### Scenario: Fork row

- **WHEN** the newest stable published upstream package version is strictly greater than the version the fork declares
- **THEN** the row reports an available update whose refresh is the fork's rebase procedure

#### Scenario: Fork upstream is not newer

- **WHEN** the newest stable published upstream package version equals or is older than the version the fork declares
- **THEN** the row reports current, states the difference when the fork is ahead, and is not selectable

#### Scenario: Only prereleases

- **WHEN** a version source publishes only prereleases
- **THEN** the newest prerelease is the checked value, it is marked as a prerelease, and the row's state is decided from that value

## ADDED Requirements

### Requirement: OpenSpec managed runtime observation

The OpenSpec presence row SHALL observe the selected runtime defined by `openspec-runtime` and report its availability, source, and version when known. It MUST appear in Environment without an update checkbox or repository pin target. Missing runtime MUST be reported as a managed-runtime state, and an ambient global CLI MUST NOT substitute for an unavailable selection.

#### Scenario: Private runtime ready

- **WHEN** the runtime manager reports a validated cached selection
- **THEN** the Environment item reports it as available with its observed version and plugin-managed source
- **AND** that version is not treated as a repository pin

#### Scenario: Explicit override ready

- **WHEN** the runtime manager selects a validated explicit executable
- **THEN** the item reports its observed version and externally managed override source
- **AND** it does not describe that executable as automatically updated by the plugin

#### Scenario: Installing or unavailable

- **WHEN** no usable runtime is selected
- **THEN** the item reports the manager's installation, configuration, unsupported, or unavailable state with applicable guidance
- **AND** it does not describe global npm installation as the prerequisite repair

#### Scenario: Global CLI exists without a selection

- **WHEN** no usable runtime is selected but the machine has global npm OpenSpec 1.15.0
- **THEN** the item continues to report the selected-runtime state
- **AND** it does not infer managed-runtime readiness from the global command

#### Scenario: Observation unavailable

- **WHEN** the runtime service is absent or its status cannot be obtained within existing dashboard bounds
- **THEN** the item reports the unavailable observation or could-not-check result without guessing from PATH
- **AND** unrelated rows retain their independently determined results

#### Scenario: Failed update retains usability

- **WHEN** refresh fails but a validated current or last-good selection remains usable
- **THEN** the item reports runtime availability
- **AND** it exposes the update warning separately

#### Scenario: External version differs

- **WHEN** the managed runtime is usable and an external terminal resolves a different version
- **THEN** that difference alone does not mark the managed runtime unavailable

### Requirement: Dashboard observation does not manage OpenSpec

Dashboard reads, checks, refreshes, and composer handoffs SHALL NOT install or update OpenSpec, trigger a runtime update check, alter runtime selection, mutate PATH, initialize projects, install skills, or synchronize project context. The runtime manager's independent lifecycle MUST remain distinct from dashboard checking. Existing check budgets and unrelated row behavior MUST remain unchanged.

#### Scenario: Dashboard refresh

- **WHEN** the user refreshes the dashboard
- **THEN** it observes the available runtime state without triggering a runtime download, update check, or context write

#### Scenario: Runtime changes independently

- **WHEN** the runtime manager activates a new version without a bundle release
- **THEN** the next dashboard observation reports the new runtime state
- **AND** no inventory pin edit or setup release is required for that observation

#### Scenario: Runtime detail guidance

- **WHEN** the user expands the OpenSpec Environment item
- **THEN** it explains private runtime ownership and applicable recovery, opt-out, or override guidance
- **AND** it offers no dashboard installation action or persistent PATH repair

#### Scenario: Existing Explore handoff

- **WHEN** selected update rows are handed to the composer
- **THEN** the dashboard preserves its existing `/openspec-explore` prompt contract, including preview, copy, existing composer content and references, non-submission, and unchanged row states
- **AND** the handoff performs no OpenSpec runtime or project-context mutation
