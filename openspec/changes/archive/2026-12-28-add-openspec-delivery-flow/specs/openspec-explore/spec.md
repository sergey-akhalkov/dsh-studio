# Spec Delta

## REMOVED Requirements

### Requirement: Official Explore through supported project context

**Reason**: The plugin no longer writes an Explore block into workspace `openspec/config.yaml`. Explore guidance is appended to the delivered `openspec-explore` skill body, as it already is for propose, update-change and apply-change.

**Migration**: No user action is needed. Workspace files already edited by an earlier release keep the historical block; remove it manually if desired. New sessions receive the guidance through the delivered skill.

## ADDED Requirements

### Requirement: Official Explore through delivered skill guidance

The plugin SHALL append its Explore-conditional collaboration guidance to the loaded body of the
delivered `openspec-explore` skill, before the adapter note, scoped to official Explore or explicit
Explore requests. It MUST NOT modify cached upstream skill files or any workspace file, including
`openspec/config.yaml`, and MUST NOT register a pre-step context synchronization hook.

#### Scenario: Official Explore loads the delivered guidance

- **WHEN** the model loads the plugin-delivered `openspec-explore` skill
- **THEN** its body includes `## DSH Explore collaboration` before the adapter note
- **AND** the cached upstream `SKILL.md` remains unchanged

#### Scenario: Another workflow loads no Explore guidance

- **WHEN** the model loads Propose, Update, Apply, Sync, or Archive
- **THEN** the delivered body contains no Explore collaboration guidance

#### Scenario: Workspace files stay untouched

- **WHEN** the plugin mounts, serves skills, or an agent step runs
- **THEN** no workspace file, including `openspec/config.yaml`, is created or modified

#### Scenario: User-owned workflow override

- **WHEN** a higher-precedence local skill overrides an official workflow
- **THEN** the plugin preserves its precedence and contents
- **AND** the override receives no plugin-owned Explore guidance

#### Scenario: No independent prompt contribution

- **WHEN** the plugin mounts or a session begins
- **THEN** Explore customization registers no Explore-specific alias, always-on delegation section,
  or root-guidance prompt loader
- **AND** the plugin's general workflow skill delivery and change-delegation pointer remain governed
  by `openspec-skills`
