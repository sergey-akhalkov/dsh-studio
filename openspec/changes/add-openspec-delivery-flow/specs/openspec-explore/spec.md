# Spec Delta

## MODIFIED Requirements

### Requirement: Official Explore through supported project context

The plugin SHALL customize official `openspec-explore` only through the `context` string of an
existing project configuration, scoped to official Explore or explicit Explore requests. Explore
customization MUST NOT add an Explore-specific skill, provider, alias, always-on section, root
prompt loader, or modify skill files. The plugin's general skill delivery and change-delegation
pointer are governed by `openspec-skills`.

#### Scenario: Official Explore reads project context

- **WHEN** official Explore reads the effective project's configuration
- **THEN** its context includes the safely maintained managed guidance alongside the preserved user context
- **AND** the guidance supplements the official workflow without changing its invocation

#### Scenario: Another workflow reads the same context

- **WHEN** Propose, Apply, Archive, or another non-Explore workflow receives project context
- **THEN** the managed Explore condition does not activate collaboration or report instructions for that workflow

#### Scenario: User-owned workflow override

- **WHEN** a higher-precedence local skill overrides an official workflow
- **THEN** the plugin preserves its precedence and contents
- **AND** it does not claim that maintaining project context makes the override follow official Explore behavior

#### Scenario: No independent prompt contribution

- **WHEN** the plugin mounts or a session begins
- **THEN** Explore customization registers no Explore-specific skill, alias, always-on delegation
  section, or root-guidance prompt loader
- **AND** the plugin's general workflow skill delivery and change-delegation pointer remain governed
  by `openspec-skills`
