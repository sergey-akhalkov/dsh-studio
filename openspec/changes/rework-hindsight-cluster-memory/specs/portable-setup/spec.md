# Spec Delta

## ADDED Requirements

### Requirement: Installer leaves Hindsight provisioning to the plugin

The one-command installer SHALL install and verify only the DSH profile and setup bundle. It MUST NOT install or update a Hindsight runtime, require `uv` or a Hindsight LLM key, prompt for Hindsight backup settings, start or stop a Hindsight daemon, or create a Hindsight logon task. Existing Hindsight data and machine-local configuration MUST remain untouched.

#### Scenario: Fresh installation without Hindsight prerequisites

- **WHEN** the installer runs on a Windows PC without `uv` or a Hindsight key
- **THEN** it installs and verifies the profile successfully and performs no Hindsight runtime action

#### Scenario: Rerun preserves Hindsight state

- **WHEN** the installer runs again on a PC that has existing Hindsight data, a configuration file, or a legacy logon task
- **THEN** it leaves those files and tasks untouched and does not start a daemon

#### Scenario: Dry run reports no Hindsight provisioning

- **WHEN** the installer runs with its dry-run option
- **THEN** no Hindsight runtime, credential prompt, daemon, or scheduled task action is planned or performed

## REMOVED Requirements

### Requirement: Installer Hindsight phase

**Reason**: Hindsight runtime installation, readiness, and backup configuration move to the plugin-managed runtime and cluster capability policy.

**Migration**: Remove the installer Hindsight phase and its options; configure runtime and backup settings through the Hindsight plugin. Existing local Hindsight data is preserved.

### Requirement: Hindsight readiness skip

**Reason**: The installer no longer provisions or evaluates a local Hindsight runtime; the plugin owns runtime readiness and updates.

**Migration**: Remove installer Hindsight readiness checks and flags such as `-NoHindsight`, `-RepairHindsight`, and Hindsight-only mode; the plugin reports runtime readiness in its own status.

### Requirement: Hindsight phase failure isolation

**Reason**: There is no installer Hindsight phase or its failure path.

**Migration**: Remove the phase-specific prompts and failure handling; the profile installation remains the installer's only contract.

### Requirement: Hindsight-only mode and entry point

**Reason**: The plugin manages runtime provisioning and activation, so the installer's separate Hindsight-only provisioning entry point is retired.

**Migration**: Remove `setup-hindsight.ps1` and Hindsight-only installer mode; use the plugin-managed runtime. Existing manual restore support may remain as a separate fallback.
