# openspec-runtime Specification

## Purpose
Provide a validated private OpenSpec standalone runtime with predictable absolute executable selection, DSH child-process exposure, automatic updates, and recovery that preserves external installations and project data.

## Requirements

### Requirement: Private managed installation

With automatic management enabled, the plugin SHALL install the official standalone OpenSpec executable into its own user-writable private cache. It MUST retain versioned executables and MUST NOT install globally, require administrator privileges, or use package install-time scripts.

#### Scenario: First installation

- **WHEN** the plugin starts with default configuration and no usable cached executable
- **THEN** it starts installation without blocking plugin mounting
- **AND** a successful installation selects a validated executable in the private cache

#### Scenario: Explicit cache root

- **WHEN** the user configures a valid absolute cache directory
- **THEN** managed downloads and versioned executables stay within that cache
- **AND** the directory is not persisted into user or machine PATH

#### Scenario: Existing unrelated cache content

- **WHEN** a managed destination contains unrelated or unidentifiable content
- **THEN** installation reports the conflict without replacing or deleting that content

### Requirement: Latest complete stable release

Automatic management SHALL select the newest complete official stable release for the platform. It MUST exclude prereleases and releases missing the required asset or checksum manifest, and MUST NOT automatically downgrade a newer usable managed installation.

#### Scenario: New stable version

- **WHEN** a newer complete stable release is available
- **THEN** the plugin attempts to install that exact release

#### Scenario: Incomplete or prerelease publication

- **WHEN** newer published entries are prereleases or lack required distribution files
- **THEN** the plugin excludes them and retains or selects the newest eligible complete stable release

#### Scenario: Installed version is newer

- **WHEN** discovery reports a stable version older than the usable selected managed installation
- **THEN** the plugin leaves the installed version unchanged

### Requirement: Validate before executable selection

The plugin SHALL verify the selected archive against its exact `SHA256SUMS` entry, extract it within security bounds, and confirm the executable's reported version before selection. Missing, ambiguous, or mismatching checksums and failed probes MUST reject the candidate.

#### Scenario: Valid candidate

- **WHEN** the archive checksum matches and the executable reports the selected release version
- **THEN** the candidate becomes eligible for activation

#### Scenario: Invalid candidate

- **WHEN** the checksum is missing, duplicated, mismatched, or the version probe fails or disagrees
- **THEN** the candidate is rejected and the current executable remains selected

### Requirement: Bounded distribution operations

Release discovery, download, extraction, and executable probes SHALL have finite time, output, and size bounds. Downloads MUST use approved official HTTPS sources. Extraction MUST reject escaping paths, links, special files, and ambiguous executable entries. The plugin MUST NOT execute remote installer scripts.

#### Scenario: Malicious or oversized archive

- **WHEN** an archive contains traversal, links, duplicate executable candidates, or excessive expanded content
- **THEN** extraction fails without writing outside the staging location or selecting the candidate

#### Scenario: Distribution operation stalls

- **WHEN** a network operation or version probe exceeds its bound
- **THEN** it terminates with an actionable failure and preserves the usable installation

### Requirement: Explicit absolute executable selection

An explicit executable override SHALL take precedence over managed selection. Otherwise the plugin SHALL select a validated cached executable independently of PATH. Every plugin-owned Host CLI operation MUST use the selected absolute executable. Status MUST identify its path, version, source, and generation.

#### Scenario: Existing npm copy

- **WHEN** a global npm OpenSpec 1.15.0 installation coexists with a usable managed standalone executable
- **THEN** Host operations use the managed absolute executable
- **AND** the npm installation and its shims remain intact

#### Scenario: Invalid override

- **WHEN** a configured executable cannot be validated
- **THEN** the plugin reports the override failure without silently selecting a different executable

#### Scenario: No usable managed selection

- **WHEN** no cached executable is usable and no explicit override is configured
- **THEN** Host operations report runtime unavailability or installation progress
- **AND** they do not silently execute an ambient global copy

### Requirement: DSH child-process exposure

When a cached runtime is ready, the plugin SHALL expose its command directory before other PATH entries to newly launched DSH session commands, agents, and terminal shells. It MUST establish this exposure before child creation, preserve unrelated entries, and avoid duplicate owned entries. Deliberate shell overrides MUST be distinguished from inherited PATH lookup.

#### Scenario: DSH terminal starts after readiness

- **WHEN** a DSH terminal shell is launched after a managed selection is ready without a shell-level command override
- **THEN** `openspec --version` resolves to the selected managed version
- **AND** the existing npm shim does not take precedence through ordinary PATH lookup

#### Scenario: Agent command starts after readiness

- **WHEN** a DSH session tool launches a child command after a managed selection is ready
- **THEN** its effective child environment includes the selected managed command directory first
- **AND** this also applies when the launcher constructs an explicit environment

#### Scenario: Runtime refresh changes the selection

- **WHEN** a new validated managed version becomes ready
- **THEN** subsequent DSH child launches receive the new managed command directory
- **AND** already running operations can finish using their acquired executable

#### Scenario: Existing terminal retains its environment

- **WHEN** a DSH terminal was opened before readiness or before a runtime change
- **THEN** the plugin does not claim that its inherited environment has changed
- **AND** guidance explains that a newly opened DSH terminal receives the current selection
- **AND** previously selected cached executables remain available

#### Scenario: Shell customization shadows the command

- **WHEN** an observed alias, function, command cache, startup configuration, or explicit environment override resolves another command
- **THEN** diagnostics distinguish that resolution from the selected runtime and provide a relevant next action
- **AND** the plugin does not modify the user's shell configuration

### Requirement: External environment and installations remain unchanged

The plugin SHALL NOT persist user or machine PATH changes, edit shell startup files, or uninstall or overwrite another OpenSpec distribution. Its environment contribution MUST be confined to the DSH Host and future children. Different external command resolution MUST NOT by itself be treated as managed-runtime failure.

#### Scenario: External terminal

- **WHEN** private runtime installation or refresh succeeds
- **THEN** an external terminal retains its normal PATH and OpenSpec resolution
- **AND** the existing global npm installation remains unchanged

#### Scenario: Coexisting external version

- **WHEN** an external environment resolves npm OpenSpec 1.15.0 while DSH selects a newer managed release
- **THEN** status can distinguish the observations without claiming that the external terminal was updated
- **AND** the version difference alone does not mark the managed runtime unavailable

#### Scenario: Other PATH contributors

- **WHEN** another component modifies unrelated Host PATH entries during plugin operation
- **THEN** runtime changes and disposal preserve those entries and their relative order

### Requirement: Automatic periodic refresh

With automatic management enabled, the plugin SHALL check on startup and periodically for stable updates, using a six-hour default interval. Concurrent refresh requests MUST coalesce, publication for the same cache MUST be serialized, and disposal MUST stop scheduling and prevent late activation.

#### Scenario: Startup with a usable executable

- **WHEN** the plugin starts with a validated cached installation
- **THEN** it selects and exposes that executable while checking for updates asynchronously

#### Scenario: Periodic update

- **WHEN** the configured refresh interval expires
- **THEN** the plugin performs one bounded update check without requiring a session request

#### Scenario: Concurrent Host processes

- **WHEN** multiple Host processes refresh the same cache
- **THEN** publication is serialized and each publisher rechecks cache state before activation

#### Scenario: Disposal during refresh

- **WHEN** the plugin is disposed while refresh work is pending
- **THEN** that work cannot later reactivate its runtime provider or process-local PATH contribution

### Requirement: Last-good preservation and recovery

A failed update SHALL preserve or restore the last validated selection. Version publication and selection activation MUST leave a recoverable current or last-good runtime after interruption. Failed candidates MUST NOT become selected, overwrite executables in use, or delete unrelated files.

#### Scenario: Download or validation fails

- **WHEN** an update fails before activation
- **THEN** callers retain the previous executable and version

#### Scenario: Activation fails

- **WHEN** final-path validation or selection publication fails
- **THEN** the plugin retains or restores the previous validated selection and reports the failure

#### Scenario: Interrupted publication

- **WHEN** startup finds incomplete staging or interrupted selection publication
- **THEN** it recovers a validated current or last-good selection before attempting another update
- **AND** incomplete candidates are not treated as active releases

#### Scenario: Current cached executable is unusable

- **WHEN** the recorded current executable fails validation and a retained last-good executable validates
- **THEN** the plugin selects the last-good executable and reports the recovery

#### Scenario: Windows executable remains in use

- **WHEN** a Windows process is using the current cached executable during refresh
- **THEN** the candidate is published separately without replacing that executable
- **AND** any file lock preventing safe activation defers the update while preserving the working selection

### Requirement: Readable runtime status and failures

Runtime status SHALL distinguish installation, update, ready, unsupported, configuration failure, and unavailable states. Failures MUST identify the failed stage and next action. Status MUST distinguish update failure, DSH command-exposure failure, and selected-executable unavailability.

#### Scenario: First installation fails

- **WHEN** no usable executable exists and installation fails
- **THEN** the plugin remains mounted and exposes the cause and recovery action

#### Scenario: Background update fails

- **WHEN** refresh fails while the selected executable remains usable
- **THEN** browsing can continue and status reports the failed update separately

#### Scenario: Child-environment exposure fails

- **WHEN** the absolute executable is usable but a DSH launcher cannot receive the managed environment
- **THEN** status reports the exposure limitation without claiming matching terminal resolution
- **AND** panel operations can continue using the absolute executable

#### Scenario: Retry

- **WHEN** the user retries runtime recovery with automatic management enabled
- **THEN** the plugin joins or starts one bounded refresh and updates the reported result

### Requirement: Opt-out and external executable

The plugin SHALL support disabling automatic management and selecting an explicit absolute native executable. External-executable mode MUST perform no automatic installation, replacement, or managed PATH exposure. With automatic management disabled and no override, the plugin MUST use a valid cached runtime or report unavailability without network access.

#### Scenario: Automatic management disabled with a cache

- **WHEN** `autoInstall` is false without an override and a cached runtime validates
- **THEN** the plugin selects it and exposes it to future DSH children
- **AND** it performs no automatic download or update check

#### Scenario: Automatic management disabled without a cache

- **WHEN** `autoInstall` is false without an override and no cached runtime validates
- **THEN** the plugin reports unavailability with override or enable-management guidance
- **AND** it does not silently fall back to the global npm installation

#### Scenario: External executable selected

- **WHEN** a valid explicit native executable is configured
- **THEN** Host operations use its absolute path and leave its update lifecycle externally owned
- **AND** the plugin releases any prior owned managed PATH contribution and does not promise matching bare-command resolution

### Requirement: Cross-platform standalone behavior

The plugin SHALL support official Windows and macOS x64/arm64 assets and Linux x64/arm64 assets matching the host libc. Unsupported combinations MUST fail readably without guessing an asset, requiring Node for the standalone binary, or silently switching installation methods.

#### Scenario: Supported host

- **WHEN** the host platform, architecture, and required libc match an official asset
- **THEN** the matching standalone distribution is selected and stored in the platform's private user cache or configured cache root

#### Scenario: Unsupported or indeterminate host

- **WHEN** no supported asset can be identified safely
- **THEN** the plugin reports the unsupported combination and permits explicit external-executable configuration

### Requirement: No implicit project or skill mutation

Runtime installation, refresh, selection, and recovery SHALL NOT initialize or mutate the user's
workspace, project artifacts, or project/user skill directories. The plugin MAY materialize the
official workflow skills from the selected executable in its private cache staging directory with an
isolated home environment and serve them as bundled-rank skills; upstream initialization and
instruction refresh in a chosen workspace MUST remain explicit operations.

#### Scenario: CLI update with existing projects

- **WHEN** the runtime updates
- **THEN** existing specs, changes, archives, project configuration, and user/project skills remain
  unchanged
- **AND** the plugin's private skill cache refreshes to skills from the selected new CLI version

#### Scenario: Global upstream skill setup

- **WHEN** guidance offers upstream global DSH skill installation
- **THEN** it explains the command's project effects and requires a deliberately selected working
  directory
- **AND** private plugin skill staging is not presented as workspace initialization

### Requirement: Removal preserves cached and external installations

Disabling or uninstalling the plugin SHALL stop its lifecycle and release its owned process-local PATH contribution without deleting cached releases, modifying persistent PATH, uninstalling another distribution, or deleting user/project files. It MUST NOT overwrite unrelated environment changes.

#### Scenario: Plugin removed

- **WHEN** the plugin row is disabled or the bundle is uninstalled
- **THEN** refresh scheduling stops and the final owned Host PATH contribution is released
- **AND** cache versions, global CLI installations, shell startup files, skills, projects, and reports remain intact

#### Scenario: Existing child outlives removal

- **WHEN** a previously launched DSH shell retains a cached runtime directory in its environment
- **THEN** plugin removal does not terminate that shell or delete the executable it can still use
