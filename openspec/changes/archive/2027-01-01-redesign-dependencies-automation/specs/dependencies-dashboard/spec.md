# Spec Delta

## REMOVED Requirements

### Requirement: Single dependency inventory
**Reason**: The setup-pin dashboard is replaced by weekly maintenance of user-selected repositories.
**Migration**: Use the `dependency-maintenance` capability; repositories discover their own dependencies at run time.

### Requirement: Derived inventory completeness
**Reason**: A committed inventory is no longer part of Dependencies.
**Migration**: Remove inventory generation and derivation from repository scripts and use project-local dependency manifests at run time.

### Requirement: Exclusions and owning files
**Reason**: The old inventory's packaging exclusions do not describe arbitrary user repositories.
**Migration**: Remove the inventory and its owning-file checks with the dashboard code.

### Requirement: Pin agreement validation
**Reason**: Pin agreement belonged to the old setup inventory, not repository maintenance.
**Migration**: Keep independent setup validation for engines, installer, provenance, and manifest agreement without the inventory copy.

### Requirement: Row shapes define their own comparison
**Reason**: The new maintenance flow researches project manifests, lockfiles, and release notes instead of the five inventory shapes.
**Migration**: Use the update policy and output requirements in `dependency-maintenance`.

### Requirement: Admissible update resolution
**Reason**: The old major-window resolver conflicts with the new stable-major and DSH-RC policy.
**Migration**: Apply the version policy in `dependency-maintenance`.

### Requirement: Update state precedence
**Reason**: The dashboard's per-row states are removed.
**Migration**: Use the maintenance journal and run outcome states in `dependency-maintenance`.

### Requirement: Row states
**Reason**: The table row states are removed with the dashboard.
**Migration**: Use the maintenance journal and report states in `dependency-maintenance`.

### Requirement: Checked upstream value
**Reason**: The dashboard's displayed upstream values are removed.
**Migration**: PR and issue evidence is recorded in the maintenance report and forge records.

### Requirement: Grouped list and default selection
**Reason**: There is no table or selection UI after the redesign.
**Migration**: The settings page selects repositories and the prompt selects applicable updates.

### Requirement: Visual contract
**Reason**: The right-sidebar table visual contract is removed.
**Migration**: The plugin settings page follows the approved maintenance settings prototype.

### Requirement: Row detail and next action
**Reason**: Table row details and Explore actions are removed.
**Migration**: Maintenance work is performed by the scheduled session; no manual row handoff remains.

### Requirement: Installed pins and re-evaluation
**Reason**: The dashboard's installed-inventory snapshot is removed.
**Migration**: Maintenance state follows the run journal and forge results.

### Requirement: Release and runtime currency
**Reason**: This dashboard release-currency rule is removed.
**Migration**: Runtime versions are handled by the project's own dependency update path.

### Requirement: Offline installation and explicit checks
**Reason**: The dashboard's automatic and explicit check model is removed.
**Migration**: Schedule remains offline-installable; the maintenance run uses local tools when executed.

### Requirement: Bounded check requests
**Reason**: The Host list route and its request budget are removed.
**Migration**: Remove the route and its check code; no dashboard check requests remain.

### Requirement: Keyboard access and stated conditions
**Reason**: The dashboard table and its keyboard interactions are removed.
**Migration**: Use standard house accessibility for the new settings page and report states from the maintenance journal.

### Requirement: Right-sidebar tab
**Reason**: The user explicitly removed the Dependencies dashboard.
**Migration**: Remove the tab, guide, command, and body registration.

### Requirement: Explore prompt handoff
**Reason**: The read-only handoff is replaced by actual maintenance runs.
**Migration**: The scheduled prompt performs updates and issues directly; no composer draft is generated.

### Requirement: OpenSpec managed runtime observation
**Reason**: The dashboard no longer reports an Environment section.
**Migration**: Use the OpenSpec plugin's own runtime surface for runtime status.

### Requirement: Dashboard observation does not manage OpenSpec
**Reason**: There is no dashboard observation left.
**Migration**: Remove the route and observation code with the rest of the dashboard.
