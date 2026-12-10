# Spec Delta

## MODIFIED Requirements

### Requirement: Portable defaults and local precedence

The setup patch SHALL carry owner defaults: default model and reasoning effort, theme, UI preferences, agent preset selection, Agent teamwork for new root sessions, the observability signal map that attributes the shipped plugins' tools and injected message source kinds to their owning plugin, and the shipped lazy MCP configuration (the `dsh-studio-mcp-lazy` row configured with `nuphus-mcp` and `serena`; no static `@deepseek-ai/dsh-mcp-client` row for either server). It MUST NOT modify the profile's own patch file, and the profile patch MUST continue to take precedence over the setup layer.

#### Scenario: Fresh profile defaults

- **WHEN** the setup is installed into a profile whose own patch is empty
- **THEN** the setup's model, theme, UI, preset, and Agent teamwork defaults are effective without further configuration

#### Scenario: Nuphus lazy default

- **WHEN** the setup is installed with no MCP override in the profile patch
- **THEN** the composed profile lists `nuphus-mcp` and `serena` in the lazy row and mounts no static adapter row for either server

#### Scenario: Local override

- **WHEN** the profile patch already sets a value that the setup also sets
- **THEN** the profile value is effective and the profile patch file is not modified by installation

#### Scenario: Restore the static Nuphus adapter

- **WHEN** the profile patch adds a static `@deepseek-ai/dsh-mcp-client` row for `nuphus-mcp` and removes the lazy Nuphus entry
- **THEN** the static adapter is effective and the lazy row starts no process; the setup does not ship that static row

#### Scenario: Observability attribution default

- **WHEN** the setup is installed with no observability override in the profile patch
- **THEN** the composed observability row carries the shipped signal map, and the Observability view attributes a mapped tool to its plugin row

## ADDED Requirements

### Requirement: Shipped Agent teamwork default

The setup owner defaults SHALL set `defaultEnabled: true` and `maxTasks: 256` on the shipped `agent-team` row on every installation. New root sessions, including ordinary forks, SHALL start in Team mode before their first model step unless a profile override or saved selection specifies otherwise. Saved selections MUST take precedence. Resuming a session MUST NOT apply the default, even without a saved selection. Descendants SHALL follow their live root's current mode.

#### Scenario: Fresh installation creates a Team-enabled root

- **WHEN** a freshly installed profile without an `agent-team` override creates a root session with no saved Team mode selection
- **THEN** Team mode is on before the first model step and the task limit is 256

#### Scenario: Ordinary fork uses the creation default

- **WHEN** an ordinary fork creates a new root session with no saved selection in a profile using the setup default
- **THEN** the fork starts in Team mode before its first model step

#### Scenario: Profile override restores off-by-default creation

- **WHEN** the profile patch sets `defaultEnabled: false` and `maxTasks: 256` on `agent-team` and a new root has no saved selection
- **THEN** the root starts with Team mode off and the task limit is 256

#### Scenario: Saved selection wins

- **WHEN** a root session already has a saved selection of Team mode off and the profile defaults new roots to Team mode on
- **THEN** the session keeps Team mode off

#### Scenario: Resume without a saved selection

- **WHEN** a session with no saved Team mode selection resumes after the setup default takes effect
- **THEN** the session resumes without applying or saving the creation default

#### Scenario: Descendants follow a live mode change

- **WHEN** a live root switches Team mode off or on while it has a descendant
- **THEN** the descendant uses the root's updated mode on its next model step
