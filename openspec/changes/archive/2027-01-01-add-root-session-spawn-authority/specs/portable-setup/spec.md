# Spec Delta

## ADDED Requirements

### Requirement: Default-enabled local session tools bundle

The setup bundle SHALL ship and enable the session-tools plugin row by default, with its package vendored through setup dependencies and generated patch, while leaving the Remote agents row disabled by default. A fresh installation MUST provide local root-session tools without enabling Remote agents; disabling the session-tools row MUST remove those tools without enabling or changing Remote agents, and generation MUST fail when the bundle is missing, duplicated, or drifted.

#### Scenario: Fresh installation

- **WHEN** a profile installs the setup bundle with default selection
- **THEN** the session-tools row is active, the Remote agents row is disabled, and local root-session tools are available

#### Scenario: Session tools are disabled

- **WHEN** the owner disables the session-tools row
- **THEN** its local tools are absent and the Remote agents row and configuration remain unchanged

#### Scenario: Generated setup drifts

- **WHEN** the session-tools fragment, package dependency, or vendored files are missing, duplicated, or differ from generated output
- **THEN** `pnpm gen:check` or `pnpm validate:repo` fails before installation
