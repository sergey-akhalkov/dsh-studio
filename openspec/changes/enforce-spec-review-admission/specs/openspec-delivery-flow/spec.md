# Spec Delta

## MODIFIED Requirements

### Requirement: Independent model authoring and review

The lead SHALL author or repair proposal, design, delta specs and tasks unless the user names
another author. The reviewer of any plan, lane or integration unit SHALL be a fresh non-author
session selected by the configured review route and its fallback order. Codex MAY research or
review, but MUST NOT review a plan it authored. Before any reviewer call the lead SHALL redact
credentials, tokens, keys and secret values.

#### Scenario: Lead author and Codex reviewer

- **WHEN** the lead authors a proposal and the plan is ready for model review
- **THEN** a fresh read-only reviewer selected by the configured spec-review route reviews the committed artifacts and returns the verdict

#### Scenario: Fallback reviewer is acceptable

- **WHEN** the preferred reviewer is technically unavailable before a verdict and the next callable candidate returns a valid verdict
- **THEN** the verdict is accepted and the record names the preferred and actual reviewers

#### Scenario: Codex authored the plan

- **WHEN** Codex authored the plan
- **THEN** the reviewer is the lead or another fresh non-author context, never the authoring Codex session

#### Scenario: Secret in the reviewed request

- **WHEN** the request or evidence contains a credential or secret
- **THEN** the outgoing reviewer prompt replaces it with a synthetic marker and the lead names the redacted category without revealing its value

### Requirement: Spec review precedes the human handoff

The lead SHALL NOT present a plan to the user as a result and MUST NOT start implementation without
a current independent model spec-review PASS for the full plan. This applies to chat, change state,
Apply, skills and delegated work. Every capture prepares a complete plan; missing, stale or
unavailable review stays review-incomplete, while draft discussion is allowed with honest status.
`openspec-apply-change` MUST refuse implementation without current PASS.

#### Scenario: Plan reaches the user only after PASS

- **WHEN** planning artifacts are complete and the independent spec review returns PASS for the current plan
- **THEN** the plan is presented to the user with the reviewed commit and review record

#### Scenario: No partial plan handoff

- **WHEN** a user asks to create a change, whether from Explore or Propose
- **THEN** the workflow prepares a complete proposal, design, delta specs and tasks before asking for spec review or handing off the plan

#### Scenario: Plan edit after PASS

- **WHEN** proposal, design, delta specs, tasks or tracked approved references change after a spec-review PASS
- **THEN** the prior PASS is stale, update requests a new spec review, and apply refuses to edit code until the new PASS is recorded

#### Scenario: Checkbox-only progress does not stale the plan

- **WHEN** only task checkbox state, review records or delivery evidence change after a spec PASS
- **THEN** the spec-review PASS remains current for the purpose of the implementation gate

#### Scenario: Spec-less change

- **WHEN** a change declares `skip_specs: true`
- **THEN** the reviewer still reviews proposal, design and tasks as a complete plan

#### Scenario: Review criteria

- **WHEN** the reviewer checks a plan
- **THEN** it checks outcome and non-goals, observable requirements and failure paths, traceability, interfaces and values, lane shape, final conformance and review tasks, and relevant data, security, compatibility and migration risks

#### Scenario: No runtime reproduction required

- **WHEN** the reviewed behavior does not exist yet
- **THEN** the spec reviewer judges feasibility from the artifacts and existing contracts without requiring runtime reproduction

#### Scenario: Review unavailable

- **WHEN** no independent reviewer route is callable or every route fails before a verdict
- **THEN** the state remains review-incomplete, the plan is not handed off as ready, Apply is closed, and the user may still discuss the draft with that status stated honestly
