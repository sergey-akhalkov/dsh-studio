# working-contract-fallback Specification

## Purpose
Keeps a minimal always-on fallback contract and the on-demand verify-change skill for work done without an active OpenSpec workflow.

## Requirements

### Requirement: Fallback contract precedence and budget

The bundle SHALL register one default-on section that applies only as fallback. Active workflow
guidance SHALL win. The section MUST NOT include OpenSpec, Workflows, goal, checkpoint or interface
rules, and its rendered text with footer MUST stay within 1,600 bytes and 400 estimated tokens.

#### Scenario: OpenSpec workflow active

- **WHEN** an OpenSpec skill is loaded
- **THEN** its delivery guidance is authoritative and the fallback contract adds no OpenSpec
  procedure of its own

#### Scenario: Session without an active workflow

- **WHEN** a session starts with the working-principles row active and no OpenSpec workflow loaded
- **THEN** the prompt contains the fallback contract and its scope, evidence and worktree rules

#### Scenario: Contract budget exceeded

- **WHEN** an edit grows the rendered fallback contract or footer beyond the documented budget
- **THEN** repository validation or the plugin test fails and reports the measured size

### Requirement: Fallback safety rules

The fallback SHALL require staying within the user's request and asking before scope expansion, destructive action, external publication outside the project's documented release flow, or irreversible choice; asking one options question for material ambiguity; requiring observed evidence; and using an isolated worktree while protecting secrets and data. Routine alpha and RC releases under the project's documented release-channel policy are authorized work, not unapproved publication.

#### Scenario: Unapproved scope expansion

- **WHEN** the work needs a new outcome, a destructive action, or external publication outside the project's documented release flow
- **THEN** the fallback requires the user's decision before the action

#### Scenario: Authorized test release

- **WHEN** the project's documented release-channel policy authorizes agent-released alpha or RC versions and the work needs such a test release
- **THEN** the fallback does not require a separate approval for that release

#### Scenario: Material ambiguity

- **WHEN** a real choice changes scope or acceptance and cannot be verified from the workspace
- **THEN** the fallback asks one question with options and costs

#### Scenario: Claim without evidence

- **WHEN** a task result has not been observed from an executed check or checked artifact
- **THEN** the fallback forbids reporting it as verified

### Requirement: Only verify-change remains on demand

The working-principles bundle SHALL ship exactly one on-demand skill, `verify-change`. It MUST NOT
ship the `working-principles` rationale skill, `instruction-budget`, `interface-design` or their
reference files. The skill adapter note SHALL point to the fallback contract, not to a removed
rationale asset. `verify-change` SHALL remain offline, model-invocable and user-invocable.

#### Scenario: Catalog

- **WHEN** the plugin lists its skills
- **THEN** the catalog contains only `verify-change`

#### Scenario: Explicit load

- **WHEN** the model or user loads `verify-change`
- **THEN** its body is available and no missing rationale or interface-design reference is required

#### Scenario: Removed skills stay removed

- **WHEN** the package manifest and bundled assets are inspected
- **THEN** no `working-principles`, `instruction-budget` or `interface-design` skill asset is
  shipped

### Requirement: Fallback opt-out and suspension

The plugin's `alwaysOn: false` setting SHALL remove only the fallback contract while leaving
`verify-change` cataloged and loadable. Disabling the row or uninstalling the plugin SHALL remove
both the contract and the skill. The footer SHALL state how the user suspends the always-on
contract for the session.

#### Scenario: Always-on disabled

- **WHEN** the row sets `alwaysOn: false`
- **THEN** the prompt omits the fallback contract and `verify-change` remains available

#### Scenario: Row disabled

- **WHEN** the row is disabled or uninstalled
- **THEN** neither the fallback contract nor `verify-change` is present
