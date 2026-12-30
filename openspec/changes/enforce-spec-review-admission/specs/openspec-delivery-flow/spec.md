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
`openspec-apply-change` MUST refuse implementation without current PASS. A plan PR MAY be opened
only after the same current PASS, and Apply MUST NOT start until that plan PR is merged by the
human owner.

#### Scenario: Plan reaches the user only after PASS

- **WHEN** planning artifacts are complete and the independent spec review returns PASS for the current plan
- **THEN** the plan is presented to the user with the reviewed commit and review record, and may be opened as a plan-only PR through the human-owned plan PR path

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

### Requirement: Integration review before PR

Integration review SHALL run on the combined implementation tree after all lane reviews pass, lanes
merge and the full gate passes, before the implementation PR. It SHALL return `met` or `gap`
evidence for every requirement and scenario; any gap, missing row or proposal/design contradiction
blocks PASS. The first round SHALL be full; later rounds SHALL focus on changed inputs and prior
findings. New code, merges or base updates invalidate PASS; checkbox state, review records and GIF
evidence do not. No code changes follow a PASS before the implementation PR. The plan PR is a
separate gate governed by its own requirement and does not require integration review.

#### Scenario: Integration gate

- **WHEN** all tasks, lane reviews and the full integrated gate are green
- **THEN** an independent reviewer checks the combined tree and returns the complete conformance verdict before the implementation PR

#### Scenario: Conformance gap

- **WHEN** any requirement or scenario lacks `met` evidence
- **THEN** integration review returns FINDINGS and the implementation PR task cannot close

#### Scenario: Code changes after PASS

- **WHEN** code changes after a recorded integration PASS
- **THEN** the PASS is stale and must be re-obtained before the implementation PR is opened or updated

### Requirement: Final PR task

The implementation PR task SHALL open the implementation PR after Apply tasks, Verify conformance,
the full gate, integration PASS and GIF preparation, include the change link, review records,
checks, GIF and deferred findings, and keep the worktree. It SHALL be separate from the plan PR and
MUST NOT include an unmerged plan. Before opening or updating it, the task SHALL refresh the branch
from the current target branch, resolve conflicts, rerun required checks when code or base changed,
and verify no merge conflicts. Every change's final `tasks.md` group SHALL include the plan PR and
implementation PR refresh/check tasks. Merge, spec sync and archive stay separate and human-owned;
Archive happens after the implementation PR is merged.

#### Scenario: PR review

- **WHEN** the implementation PR is opened
- **THEN** the human reviewer can see the change link, review records, checks, GIF evidence and deferred non-blocking findings, and the worktree remains available

#### Scenario: Separate plan and implementation PRs

- **WHEN** the change has a merged plan PR and completed implementation
- **THEN** the implementation PR contains only implementation, tests, generated outputs, task progress and review evidence, not the unmerged plan artifacts

#### Scenario: Merge is separate

- **WHEN** the PR is open and reviewed
- **THEN** no merge, auto-merge, spec sync or archive has been performed by the PR task

#### Scenario: Branch refreshed before PR

- **WHEN** the implementation PR is opened or updated after the target branch advanced
- **THEN** the working branch contains the current target branch, conflicts are resolved, required checks are rerun when code or the base changed, and the PR is mergeable with no merge conflicts

## ADDED Requirements

### Requirement: Plan PR after Propose

For a change that enters Propose under this contract, after Propose completes the full plan and
Review records a current independent spec-review PASS, the workflow SHALL open a separate plan PR
before Apply. The plan PR SHALL target the current target branch, contain only the change's
planning artifacts, tracked approved references and review records, and include the change and
review links. It MUST NOT contain implementation code. Before opening or updating it, the task
SHALL refresh the planning branch from the current target branch, resolve conflicts, verify no
merge conflicts and rerun spec review if plan inputs changed. Merging the plan PR is the human
owner's task; agents MUST NOT merge it or enable auto-merge. Apply MUST NOT start until the plan PR
is merged; Apply then starts in a fresh implementation branch from the refreshed target branch.
Plan changes after PASS stale the review; plan changes after the plan PR merged require fresh PASS
and a new merged plan PR before Apply continues. A change already in Apply with an open PR before
this contract takes effect continues its in-flight delivery under the prior contract; the plan and
implementation PR gates apply to every change that starts Propose afterward.

#### Scenario: Plan PR opens only after spec-review PASS

- **WHEN** Propose has drafted the complete plan but no current independent spec-review PASS exists
- **THEN** no plan PR is opened and Apply stays closed

#### Scenario: Plan PR contains only the plan

- **WHEN** the plan PR is opened after current spec-review PASS
- **THEN** it contains proposal, design, delta specs, tasks, tracked approved references and review records, with no implementation code

#### Scenario: Owner merges plan PR before Apply

- **WHEN** the plan PR is open and reviewed by the owner
- **THEN** the agent does not merge it or enable auto-merge, and Apply waits until the owner has merged it and a fresh implementation branch is created from the refreshed target branch

#### Scenario: Plan change reopens review

- **WHEN** proposal, design, delta specs, tasks or tracked approved references change after spec-review PASS
- **THEN** the prior PASS is stale, the plan PR is updated or replaced, fresh PASS is required, and Apply waits for the updated plan PR to be merged

#### Scenario: Separate from the implementation PR

- **WHEN** implementation starts after the plan PR merge
- **THEN** the later implementation PR is a distinct PR that does not contain the unmerged plan commits
