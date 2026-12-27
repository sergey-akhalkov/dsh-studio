# dependencies-dashboard Specification

## Purpose
Gives the setup one place that names every third-party upstream it relies on, shows whether each one is
behind in a way the repository can accept, and hands an ordered update plan to the session instead of
mutating the machine or the repository itself.

## Requirements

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

### Requirement: Derived inventory completeness

Validation SHALL derive the required inventory from the repository rather than trust the list: every
provenance-lock upstream, git bundle specification, setup pin, engines entry, NOTICE fork, and production
dependency of a shipped package. It SHALL fail when a derived upstream has neither its own row nor
coverage by another row.

#### Scenario: Every derived upstream is covered

- **WHEN** validation runs offline
- **THEN** each derived upstream either has its own row or is listed in another row's coverage, and a derived upstream with neither fails the run

### Requirement: Prerequisite coverage and exclusions

The inventory SHALL declare a prerequisite coverage list, and validation SHALL fail when a covered
prerequisite has no row, when a covered prerequisite's document no longer names its command, or when an
excluded package is not build-time only. A package a shipped package depends on SHALL keep its production
row.

#### Scenario: Covered prerequisite removed

- **WHEN** a row listed in the inventory's prerequisite coverage is deleted
- **THEN** validation fails and names the missing prerequisite

#### Scenario: Documented prerequisite drift

- **WHEN** a covered prerequisite's declared document no longer names its command
- **THEN** validation fails and names that prerequisite

#### Scenario: Excluded packages are build-time only

- **WHEN** a package appears in the root devDependencies and in a shipped package's production dependencies
- **THEN** it keeps exactly one production row and is not treated as an excluded build dependency

#### Scenario: Excluded classes are named

- **WHEN** the inventory is inspected
- **THEN** the repository's build-time dependencies and host shell requirements are absent from the rows and each is named in the exclusion list with its reason
- **AND** Windows PowerShell 5.1+ is present as a named host exclusion, and validation fails when it is missing

#### Scenario: Prerequisite command tokens

- **WHEN** a covered prerequisite's document contains its command only inside a longer token
- **THEN** validation fails and names the document and the missing complete command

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

### Requirement: Admissible update resolution

A release row's newest admissible version SHALL be the highest published release that satisfies its
declared range. A row that declares no range SHALL consider only releases in the same major series as
its pinned value.

#### Scenario: Highest admissible release

- **WHEN** several published releases satisfy the row's range
- **THEN** only the highest of them is considered as the update target

#### Scenario: No declared range

- **WHEN** a release row declares no range and upstream publishes a new major series
- **THEN** the newest release in the pinned major series is considered and the new major is not

### Requirement: Update state precedence

A release row SHALL report an available update when an admissible stable release is newer than its pinned value, SHALL report that a decision is required when only a stable release outside its range is newer, and SHALL report current otherwise. The comparison SHALL use the newest stable release; a newer prerelease SHALL NOT create an update or a decision while a stable release exists, and when no stable release exists the newest prerelease SHALL be used and marked. It MUST NOT report both an update and a required decision, and a newer stable release outside the range SHALL be stated in the row's detail.

#### Scenario: Release inside the range only

- **WHEN** the newest stable published release satisfies the row's range and is newer than the pinned value
- **THEN** the row reports an available update to that release

#### Scenario: Release outside the range only

- **WHEN** every newer stable published release is outside the row's range
- **THEN** the row reports that a decision is required, names the newest such release as the checked latest value, and reports no update target, so an unapproved major is never installable

#### Scenario: Both exist

- **WHEN** a stable release inside the range and a stable release outside it are both newer than the pinned value
- **THEN** the row reports an available update to the release inside the range, its detail names the outside release as requiring a decision, and the row stays selectable

#### Scenario: Only a newer prerelease

- **WHEN** a stable release at or below the pinned value exists and a newer prerelease is published
- **THEN** the row reports current, the checked latest value is the stable release, and the prerelease creates neither an update nor a decision

#### Scenario: No stable release

- **WHEN** every published release is a prerelease
- **THEN** the newest prerelease is the checked latest value, it is marked, and the update or decision state is decided from it

### Requirement: Row states

Every row SHALL report exactly one state from those its shape permits. A failed source or an incomplete
lookup SHALL produce could not check and MUST NOT produce current or unpinned, except where a local fact
decides the state: that state SHALL stand and its unavailable upstream information SHALL be reported
separately. Machine presence SHALL be reported separately from a release, commit, fork, or range row's
state, while a presence row's state IS the lookup result.

#### Scenario: Source failure

- **WHEN** a registry or release source cannot be reached
- **THEN** that row reports could not check and offers a retry

#### Scenario: Partial failure

- **WHEN** one source fails while others answer
- **THEN** the answered rows keep their states, including a current row staying current, and only the rows using the failed source report could not check

#### Scenario: Presence is separate

- **WHEN** a row's pinned value is current and its command is present on the machine
- **THEN** the row reports current and states the machine presence separately

### Requirement: Checked upstream value

The check SHALL report the newest upstream value it observed separately from the update target, so a row can state the installed pin or running runtime, the checked latest value, and the target an update would use. A release row's latest value SHALL be the newest stable published release even when it is outside the declared range; a fork row's SHALL be the newest stable published upstream version; a commit row's SHALL be the newest stable release tag; and a range row's SHALL be the newest stable published runtime release. When a version source publishes no stable release, the newest prerelease SHALL be the latest value and SHALL be marked as a prerelease. A presence row has no version values. The latest value MUST be null when the row's source did not answer. Once a commit row's release list has answered, its newest stable release tag SHALL remain the latest value even when the tag object or ancestry comparison fails afterwards, with the update target null. The reported latest value SHALL carry whether it is a prerelease so the page can mark it. The Host MUST validate the latest value against the wire display contract before emitting it; an over-long or unsupported upstream value SHALL become unavailable at that row instead of rejecting the whole snapshot.

#### Scenario: Compatible patch and newer major

- **WHEN** a release row's newest admissible release is a compatible patch and a newer stable major exists outside its range
- **THEN** the row reports the patch as its update target and the newer major as the checked latest value, and its detail states that the major requires a decision

#### Scenario: Fork ahead of upstream

- **WHEN** a fork's pinned version is newer than the newest stable published upstream version
- **THEN** the row reports current, states the older upstream value as the checked latest value, and offers no update or update target

#### Scenario: Unavailable latest

- **WHEN** a source-backed versioned row's source does not answer
- **THEN** its checked latest value is null, the row states that the latest value is unavailable, and a locally decided range or presence state still stands

#### Scenario: Latest is separate from the target

- **WHEN** a row's checked latest value is newer than its update target, or older than its installed pin
- **THEN** the page shows both values so the target and the newest upstream value cannot be confused

#### Scenario: Ancestry failure keeps the observed tag

- **WHEN** a commit row's release list answers but the tag object or ancestry comparison later fails
- **THEN** the row reports could not check with the observed stable tag as the checked latest value and no update target

#### Scenario: Over-long latest value

- **WHEN** an upstream latest value is longer than the wire display contract allows
- **THEN** that row's latest value is unavailable, the row keeps its own state, and every healthy sibling row still decodes and renders

#### Scenario: Stable preferred

- **WHEN** a stable release and a newer prerelease are published
- **THEN** the checked latest value is the stable release, not the prerelease

#### Scenario: Prerelease fallback

- **WHEN** no stable release exists
- **THEN** the checked latest value is the newest prerelease and it is marked as a prerelease

### Requirement: Grouped list and default selection

The tab SHALL present the versioned rows in a table grouped by the decision each row needs: updates available, up to date, needs attention, or could not check, in that fixed order, and SHALL skip a group with no rows. Range and presence rows SHALL be listed separately in an Environment section and MUST NOT appear in the selection table or the announced count. Versioned rows SHALL be selectable by checkbox; the default selection SHALL be every versioned row reporting an available update; the table's header checkbox SHALL select all updates and show a mixed state for a partial selection. Release, commit, and fork rows are selectable when their check reports an update; current, decision, could-not-check, unpinned, not-installed, and needs-attention rows MUST NOT be selected by the default, by select-all, or by the announced count.

#### Scenario: Default selection

- **WHEN** the tab opens with a release update, a commit update, and a fork update
- **THEN** all three are selected, the primary action names that count, and the prompt contains one line for each

#### Scenario: Select all

- **WHEN** the user selects all through the header checkbox
- **THEN** only rows whose shape allows selection and that report an update become selected
- **AND** the header checkbox shows a mixed state when only part of the update rows are selected

#### Scenario: Current release is not selectable

- **WHEN** a release row reports current
- **THEN** it cannot be selected by hand, by select-all, or by the announced count, because it has no update target

#### Scenario: Decision row

- **WHEN** a release row reports that a decision is required
- **THEN** its checkbox is unavailable and the row states why it cannot be included

#### Scenario: Decision groups

- **WHEN** the check reports rows in more than one decision group
- **THEN** the tab renders the non-empty group headings in the fixed order and states each group's row count
- **AND** no heading is rendered for a group with no rows

#### Scenario: Environment is separate

- **WHEN** the check reports range and presence rows
- **THEN** they appear in the Environment section with their used-by label and state
- **AND** they carry no checkbox and never enter the selection, the select-all, or the announced count

### Requirement: Visual contract

The tab SHALL use the house control primitives and `--dsw-*` tokens, one visible purpose line, and one filled primary action; it MUST NOT introduce a page-specific colour, radius, or control style. The versioned rows SHALL be a table with a sticky header and the Environment SHALL be a separate list; the footer SHALL be sticky and state the selection and the reason when the primary action is disabled. The owner-approved mockup tracked at `mockups/dependencies-redesign.html` in this change SHALL be the visual reference for the tab header, table, Environment, footer, prompt preview, and narrow layout; the implementation SHALL match its anatomy, labels, and relative placement, and any deliberate difference SHALL be recorded in the design.

#### Scenario: Row anatomy, group headers, and footer hierarchy

- **WHEN** the tab renders rows with updates available, up to date, needs attention, and could not check
- **THEN** each group heading names its decision and row count, and each row shows a checkbox only when the row is selectable, its name and monospace package or repository, a used-by label, the installed pin or running runtime, the checked latest stable value in monospace or `Unavailable`, and the installed version coloured by the row's state
- **AND** the sticky footer states the selected count, places **Preview prompt** as a secondary action beside the single filled primary action, and states the reason when the primary action is disabled because no live session resolves or nothing is selected

#### Scenario: Environment anatomy

- **WHEN** the tab renders the Environment
- **THEN** each item shows its name, used-by label, state, and a subline with the running version and declared window or with the presence result
- **AND** the item carries no checkbox and no update action

#### Scenario: Narrow panel

- **WHEN** the tab is narrower than the breakpoint
- **THEN** the used-by label moves under the dependency name and the current and latest values stay readable at the right
- **AND** the package or repository stays available in the row detail and as the row title

#### Scenario: Prompt preview

- **WHEN** the user opens the prompt preview
- **THEN** the footer area shows the exact prompt text and a Copy action without introducing a new control style

#### Scenario: One purpose line and one primary action

- **WHEN** the tab is ready
- **THEN** exactly one purpose line names the job and exactly one filled primary action sits in the footer

#### Scenario: Mockup match

- **WHEN** the implementation is compared with the tracked mockup at 430, 500, and 700 px in both themes
- **THEN** the tab header, table columns and group labels, Environment layout, footer actions, prompt preview, and narrow row layout match the mockup's anatomy and labels
- **AND** the sample data and the review page's chrome are not part of the contract, and every deliberate difference is recorded in the design

### Requirement: Row detail and next action

A table row and an Environment item SHALL expand to show the dependency's name and package or repository, the document that owns the value, the plugin or feature that uses it, the exact command or edit that refreshes it, the follow-up steps that make the update effective (including the matching inventory pin edit before any regeneration), the upstream release link, the row's risk note, and the machine presence when the row declares one. A release row that requires a decision SHALL offer one secondary action that writes a composer draft asking for that newer release to be assessed; it MUST NOT update anything.

#### Scenario: Expanded detail

- **WHEN** the user expands a table row
- **THEN** it shows the check result, used by, owning document, package or repository, refresh command, follow-up steps including the inventory pin edit, the release link, and the risk note

#### Scenario: Environment detail

- **WHEN** the user expands an Environment item
- **THEN** it shows the same package or repository, owner, used-by, refresh, risk, and release information that applies to its shape, with no update action

#### Scenario: Machine presence

- **WHEN** a versioned row declares a machine presence
- **THEN** the detail states whether the command is installed, separately from the version state

#### Scenario: Decision row next action

- **WHEN** the user asks to assess a release row that requires a decision
- **THEN** one composer draft naming that row and release appears in the current session and nothing is updated

### Requirement: Installed pins and re-evaluation

Each report SHALL describe the pins of the bundle that is running. Installing a release SHALL change the pinned value only, and the row SHALL then be evaluated by its shape's own rules. The prompt handoff SHALL change no state either: after a completed check the displayed state is that check's result.

#### Scenario: Handoff alone preserves state

- **WHEN** the prompt is handed off and no further check has completed since
- **THEN** the rows keep their previous states and the tab states that the release has to be installed first

#### Scenario: A later check decides

- **WHEN** a check completes after the handoff and one of its sources fails
- **THEN** that row reports could not check, the other rows report that check's result, and the previous snapshot stays available with its timestamp

#### Scenario: Installed but still behind

- **WHEN** a release carrying a newer pin is installed while a newer stable admissible release exists
- **THEN** the row reports an available update to that release

#### Scenario: Installed with only a newer outside-range release

- **WHEN** a release carrying a newer pin is installed and the only newer stable release is outside the row's range
- **THEN** the row reports that a decision is required, exactly as the precedence rule yields

### Requirement: Release and runtime currency

A bundled pin SHALL become current only through an installed release, and the page SHALL say so. A range
row SHALL be evaluated from the running runtime on every check and MUST NOT require a release to become
current.

#### Scenario: Runtime moved back inside its window

- **WHEN** a range row's unsupported runtime is replaced by one inside the window and the bundle version is unchanged
- **THEN** the next check reports the row as current without any installation of a new bundle

#### Scenario: Supported runtime below a newer in-window release

- **WHEN** a range row's running version is inside the window and a newer release inside the window exists
- **THEN** the row still reports current and shows that release as information only

### Requirement: Offline installation and explicit checks

The bundle MUST install, mount, and render every state from its built-in inventory with no network access. A check MUST run at most once per application run, a plain read SHALL share that run's result, and an explicit refresh SHALL start exactly one new check. No check runs at installation, at session start, from the host at boot, or when the tab opens.

#### Scenario: Offline render

- **WHEN** the machine has no network access
- **THEN** rows using a registry report could not check, a range row keeps the state its local runtime gives while marking its release information unavailable, the Environment keeps its presence results, and the prompt handoff stays described

#### Scenario: Fresh run

- **WHEN** the application starts and the dashboard module registers
- **THEN** exactly one check runs, further plain reads send no requests, an explicit refresh starts one new check, and the tab header says no check has run until the first completes

#### Scenario: Opening the tab shares the check

- **WHEN** the tab opens after the first check completed
- **THEN** it renders that snapshot and starts no new check

#### Scenario: Registered route

- **WHEN** the Host plugin applies in a Web host with the fetch registry
- **THEN** it contributes exactly the `GET /api/plugins/dsh-studio-dependencies/list` route, and both a plain read and an explicit refresh are served through that registered handler

### Requirement: Bounded check requests

Each check MUST send at most one request per release, fork, or range row and at most four per commit
row, at most four requests in flight, ten seconds per request, and twenty seconds in total. Every
request MUST refuse redirects. A row unresolved at the deadline SHALL report could not check, and a
failed later check MUST keep the previous successful snapshot.

#### Scenario: Annotated tag within the cap

- **WHEN** a commit row's newest release tag is annotated
- **THEN** the row completes with the release read, the tag ref, the tag object, and the ancestry comparison, and reports no more than four requests

#### Scenario: Incomplete comparison

- **WHEN** a commit row cannot complete its ancestry comparison within its allowance after its release list answered
- **THEN** the row reports could not check with the observed tag as its checked latest value, a required decision is reported only for a confirmed divergence, and the plan target is null

#### Scenario: Stalled presence lookup

- **WHEN** a versioned row's presence lookup stalls while its source answers within the deadline
- **THEN** the row keeps its completed version state, reports only the unresolved presence as could not check, and the check does not wait for the lookup past the deadline
- **AND** the lookup starts no further filesystem probe while the first probe is pending

#### Scenario: Budget exhaustion

- **WHEN** a check reaches its request or time budget
- **THEN** the unresolved rows report could not check, the answered rows keep their states, and the snapshot keeps its timestamp

#### Scenario: Redirect refused

- **WHEN** a request answers with a redirect
- **THEN** the redirect target is never contacted, a row whose state depends on that request reports could not check, and a row whose state comes from a local fact keeps that state while marking its upstream information unavailable

#### Scenario: Snapshot retention

- **WHEN** a later check fails after an earlier check succeeded
- **THEN** the earlier snapshot stays available with its timestamp

#### Scenario: Presence makes a check incomplete

- **WHEN** a later check's version sources answer but a presence lookup becomes indeterminate after an earlier complete check
- **THEN** the fresh rows report the new presence result, the latest attempt is marked failed, and the earlier successful rows and timestamp stay available as the previous snapshot

### Requirement: Keyboard access and stated conditions

Each row's condition SHALL be stated in words in addition to any colour or icon — in its group heading, in its row detail, and to assistive technology — and the tab SHALL be operable from the keyboard: every row disclosure, every checkbox, the header select-all, the Environment disclosure, the prompt preview and Copy, the primary action, and the retry action MUST be reachable and activatable in order, with a visible focus ring. The empty, loading, degraded, handed-off, and no-live-session states MUST each state the next action.

#### Scenario: Condition in words

- **WHEN** a row reports a state
- **THEN** the state is readable as text without relying on colour

#### Scenario: Keyboard operation

- **WHEN** the user navigates with the keyboard alone
- **THEN** they can select rows, toggle the header select-all, expand a row or an Environment item, open and copy the prompt preview, and activate the primary action in order with a visible focus ring

#### Scenario: Degraded state next action

- **WHEN** every source fails
- **THEN** the tab states that the affected rows are unknown and offers a retry

#### Scenario: No live session

- **WHEN** no live session resolves
- **THEN** the primary action is disabled with its reason in words and the Copy action remains reachable

#### Scenario: Handed-off state

- **WHEN** the prompt write succeeds
- **THEN** the footer states that the prompt was added to the composer in words and no row is marked current

### Requirement: Right-sidebar tab
The dashboard SHALL register as a session-scoped right-sidebar tab, opened from the right sidebar's guide and the command palette, and SHALL be absent from Settings. Its title SHALL name the tab, and its header SHALL state the last completed check's update count or that no check has run. A profile without the right-sidebar services SHALL keep the check without rendering the tab.

#### Scenario: Guide opens the tab
- **WHEN** the right-sidebar services are present and a session is live
- **THEN** the guide lists a Dependencies card whose activation opens the tab at its root address

#### Scenario: Command opens the tab
- **WHEN** the user selects the Dependencies command
- **THEN** the tab opens at its root address and its body renders the current snapshot

#### Scenario: No live session
- **WHEN** no session is live
- **THEN** the tab is not available
- **AND** the once-per-run check still starts at client registration

#### Scenario: Header count
- **WHEN** the last completed check found rows with an available update
- **THEN** the tab header states that count and the check time
- **AND** before the first check it states that no check has run

#### Scenario: Settings absence
- **WHEN** the user opens Settings
- **THEN** no Dependencies section or navigation icon is present

#### Scenario: Plugin absent
- **WHEN** the bundle row is disabled or the plugin is uninstalled
- **THEN** the tab and its guide card are absent

### Requirement: Explore prompt handoff
The dashboard's one primary action SHALL append a single `/openspec-explore` prompt for the selected update rows to the current session's composer, without submitting it or changing any row state. The prompt SHALL name each row's current and target value, latest value when different, and used-by label, and SHALL ask the agent to discuss first and not edit files or create a change. The prompt SHALL be previewable and copyable without a live session.

#### Scenario: Prompt content
- **WHEN** the user activates the primary action with selected update rows
- **THEN** one prompt lists each selected row with its current value, target value, latest value when different, and used-by label
- **AND** the prompt starts with `/openspec-explore` and ends with a request to discuss first and not edit files or create a change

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
