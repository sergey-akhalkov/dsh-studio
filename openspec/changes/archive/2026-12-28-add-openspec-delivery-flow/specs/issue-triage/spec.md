# Spec Delta

## MODIFIED Requirements

### Requirement: A proposal is a draft

A triage run SHALL write one change draft per cluster under `.dsh/issue-triage/drafts/<name>/` and
MUST NOT create `openspec/changes/<name>/` itself.

#### Scenario: A drafted cluster

- **WHEN** a cluster is promoted to a proposal
- **THEN** its requirements, architecture, and interface drafts exist under
  `.dsh/issue-triage/drafts/<name>/` and no change directory exists yet

### Requirement: Promotion enters the normal intake

After the owner promotes a draft, the lead SHALL invoke the normal OpenSpec propose workflow and
carry the draft into its artifacts. The propose workflow's independent spec review decides
readiness before implementation. A direct `openspec new change` call MUST NOT be the documented
promotion path.

#### Scenario: Promotion starts the intake

- **WHEN** the owner decides to promote a draft
- **THEN** the lead invokes the packaged OpenSpec propose workflow and its independent spec review
  decides readiness before implementation
