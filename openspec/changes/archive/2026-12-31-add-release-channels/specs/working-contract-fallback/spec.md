# working-contract-fallback Delta Spec

## MODIFIED Requirements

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
