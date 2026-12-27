# Spec Delta

## MODIFIED Requirements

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
