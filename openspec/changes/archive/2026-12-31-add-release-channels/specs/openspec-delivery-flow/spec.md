# openspec-delivery-flow Delta Spec

## ADDED Requirements

### Requirement: Project release policy in packaged guidance

The packaged delivery and archive guidance SHALL defer release authority to the repository's documented release-channel policy. Alpha releases allowed by that policy are optional agent-internal test builds; a verified RC allowed by that policy completes the agent's delivery work; stable releases, PR merges, auto-merge, spec sync and archive remain owner-owned. Guidance MUST NOT ban project-authorized alpha/RC releases unconditionally or grant release authority without project policy.

#### Scenario: Project authorizes alpha and RC releases

- **WHEN** the repository release policy authorizes agent-released alpha or RC versions
- **THEN** the guidance does not require owner confirmation for optional alpha test builds or final verified RC releases and does not forbid the required release-commit push

#### Scenario: Project has no autonomous release policy

- **WHEN** the repository has no documented policy authorizing autonomous prerelease publication
- **THEN** the guidance does not grant autonomous alpha or RC release authority

#### Scenario: Owner-owned operations remain owner-owned

- **WHEN** a stable release, PR merge, auto-merge, spec sync or archive is required
- **THEN** the guidance still reserves the action to the owner

#### Scenario: Alpha does not satisfy delivery release

- **WHEN** only an alpha release has been published for a change
- **THEN** the delivery record MUST NOT mark the change released or treat it as satisfying Done-Done

#### Scenario: Verified RC satisfies delivery release

- **WHEN** a verified RC release has been published for a completed change
- **THEN** the delivery record MAY mark the change released with that RC version, and the agent's delivery work is complete
- **AND** archiving still requires the owner's explicit `/openspec-archive-change` command and archive PR merge

## MODIFIED Requirements

### Requirement: Scope consent and approved plan

Explore and Propose SHALL own scope clarification and material questions, with options and costs when a real choice exists. The approved `tasks.md` SHALL authorize only its listed tasks, not new scope, destructive actions, external publication or changed contracts, except optional alpha test builds and final verified RC releases made under the project's documented release-channel policy. The fallback SHALL keep only one short guard against unapproved scope expansion.

#### Scenario: Approved plan

- **WHEN** the user approves a plan and asks to apply it
- **THEN** apply does not re-ask for each listed task and stops if the work needs new scope

#### Scenario: Authorized test release

- **WHEN** the project's documented release policy authorizes autonomous alpha or RC releases and the approved work needs an optional live test build or a final verified RC
- **THEN** apply may publish that alpha or RC release without a new owner approval

#### Scenario: Material choice

- **WHEN** a scope decision has real alternatives
- **THEN** Explore or Propose asks with the recommended option first and the cost of each option
