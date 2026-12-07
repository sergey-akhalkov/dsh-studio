# Spec Delta

## ADDED Requirements

### Requirement: Change-delegation Codex route default

The setup owner defaults SHALL set the `dsh-studio-codex-subagent` row's model to `gpt-6.2-astra`
and its reasoning effort to `xhigh`, so a fresh install delegates change authoring to the model the
shipped reviewers use. The profile patch SHALL continue to take precedence over the setup layer.

#### Scenario: Fresh install

- **WHEN** the setup is installed into a profile whose own patch is empty
- **THEN** the composed `dsh-studio-codex-subagent` row carries model `gpt-6.2-astra` and
  reasoning effort `xhigh`

#### Scenario: Profile override

- **WHEN** the profile patch sets a different model on the `dsh-studio-codex-subagent` row
- **THEN** the profile value is effective and the setup default does not override it
