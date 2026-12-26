# Spec Delta

## MODIFIED Requirements

### Requirement: On-demand skill body

The skill MUST remain listed in the catalog and loadable on demand through model or user invocation.
With always-on enabled, the same full skill body is also delivered in the system prompt. When
`alwaysOn` is disabled, installing the plugin MUST NOT place the full body in the prompt until the
model or user invokes the skill; the skill MUST stay loadable in later sessions while the row remains
active.

#### Scenario: Default always-on delivery

- **WHEN** a session starts in a profile where the plugin row is active with default configuration
- **THEN** the catalog advertises the skill's description and the assembled system prompt contains the full skill body

#### Scenario: Catalog entry only

- **GIVEN** the profile patch sets the plugin's `alwaysOn` configuration to false
- **WHEN** a session starts after installation and the skill is not invoked
- **THEN** the catalog advertises the skill's description and the full skill body is absent from the assembled prompt

#### Scenario: Explicit invocation

- **WHEN** the model or the user invokes the packaged skill
- **THEN** its body is rendered as skill content for that session

#### Scenario: Disabled row

- **WHEN** the profile patch disables the plugin's row
- **THEN** the skill is absent from the catalog

### Requirement: Default-on always-on ruleset

When a package ships an always-on ruleset, the plugin SHALL register that packaged prompt as a
system-prompt contribution by default, so sessions started while the row is active receive it without
invoking the skill. For Ponytail, the always-on contribution MUST carry the full pinned `SKILL.md`
body, including its level definitions. A configuration switch MUST disable the always-on contribution
while keeping the on-demand skill available; disabling or uninstalling the row MUST disable every
contribution the package has. A package that ships no ruleset adds no system-prompt contribution.

#### Scenario: Fresh installation

- **WHEN** a session starts in a profile where the plugin row is active with default configuration
- **THEN** the assembled system prompt contains the packaged full skill body when the package ships one, and carries no contribution from that row when it does not

#### Scenario: Configuration opt-out

- **WHEN** the profile patch sets the plugin's `alwaysOn` configuration to false
- **THEN** the assembled prompt omits the ruleset, and the skill remains cataloged and loadable

#### Scenario: Suspend in conversation

- **WHEN** the user asks to stop Ponytail or return to normal mode
- **THEN** the adapter text directs the agent to suspend the ruleset for the rest of the session

#### Scenario: Row removal

- **WHEN** the row is disabled or the plugin is uninstalled
- **THEN** neither the ruleset nor the skill is present
