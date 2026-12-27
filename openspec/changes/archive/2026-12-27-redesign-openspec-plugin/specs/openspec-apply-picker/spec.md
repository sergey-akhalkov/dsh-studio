## REMOVED Requirements

### Requirement: Native picker registration

**Reason**: The `/openspec-apply` picker is removed.
**Migration**: Use panel actions or installed upstream workflow commands; there is no replacement picker.

#### Scenario: Client starts

- **WHEN** the rebuilt plugin loads
- **THEN** it registers no `/openspec-apply` picker command

### Requirement: Unfinished change list

**Reason**: Picker-specific list presentation is removed.
**Migration**: Browse changes through the retained panel under `openspec-panel`.

#### Scenario: User browses changes

- **WHEN** the user opens the panel
- **THEN** its own specification governs change listing without a picker surface

### Requirement: Workspace-local root only

**Reason**: The picker no longer resolves workspaces.
**Migration**: Preserve panel workspace isolation under its own requirements.

#### Scenario: Picker removed

- **WHEN** the client loads
- **THEN** no picker-specific workspace lookup occurs

### Requirement: Pick fills the command line

**Reason**: Picker selection no longer exists.
**Migration**: The panel retains its independently specified Apply draft action.

#### Scenario: Apply from panel

- **WHEN** the user activates the retained panel Apply action
- **THEN** the panel's composer-handoff contract governs the draft

### Requirement: Workspace-scoped list endpoint

**Reason**: The picker endpoint contract is retired with the picker.
**Migration**: Retain the shared route as needed by the panel with its existing authorization and workspace protections.

#### Scenario: Panel reads changes

- **WHEN** the panel requests its change list
- **THEN** the retained route follows panel authorization and workspace requirements

### Requirement: Readable failures

**Reason**: Picker error presentation is removed.
**Migration**: Runtime and panel capabilities govern unavailable CLI and read failures.

#### Scenario: CLI unavailable

- **WHEN** the panel cannot obtain a selected executable
- **THEN** the runtime and panel expose recovery guidance without a picker error surface

### Requirement: Graceful degradation

**Reason**: Picker-specific service degradation is no longer applicable.
**Migration**: Keep the runtime and replacement Explore independent of optional Web panel services.

#### Scenario: Non-Web host

- **WHEN** the plugin loads without client command services
- **THEN** no picker registration is attempted and the remaining host capabilities can mount

### Requirement: Bundle integration

**Reason**: Picker code and packaging are removed.
**Migration**: Retained panel and replacement capabilities ship through the existing package and row.

#### Scenario: Generated setup

- **WHEN** the setup bundle is regenerated
- **THEN** its OpenSpec package contains the retained panel without picker registration
