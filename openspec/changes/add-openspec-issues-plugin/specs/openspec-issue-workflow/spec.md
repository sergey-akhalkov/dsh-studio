# openspec-issue-workflow Specification

## Purpose

Defines how maintainer labels and review discussions drive the existing OpenSpec phases through issues and pull requests while preserving every independent review, human merge, release and closeout rule.

## ADDED Requirements

### Requirement: Intent labels are the only phase commands

On an issue, `openspec-explore`, `openspec-propose`, `openspec-apply` and `openspec-archive` SHALL be the only phase commands. Bot-owned phase review, phase done and `openspec-attention` labels MUST NOT start work; exactly one intent label MUST be present to accept a phase, and multiple intents MUST park the item with an explanation instead of choosing one.

#### Scenario: One intent starts its phase

- **WHEN** a maintainer sets only `openspec-explore` on an otherwise unbound issue
- **THEN** the plugin accepts Explore for one work item and creates or reuses its sole lead session

#### Scenario: Two intents conflict

- **WHEN** an issue carries both `openspec-propose` and `openspec-apply`
- **THEN** no phase runs, the item is visibly parked for ambiguous intent and no label is chosen arbitrarily

#### Scenario: Bot status is not a command

- **WHEN** an item carries `openspec-propose-review` or `openspec-propose-done` without an intent label
- **THEN** the plugin observes or repairs its display state but starts no new phase

### Requirement: Managed label lifecycle and ownership

A phase SHALL keep its human intent label while work is queued or running, replace it with `openspec-<phase>-review` only after verified publication, and replace review with `openspec-<phase>-done` only after verified merge. Starting a phase SHALL remove only previously owned phase status or done labels; `openspec-attention` is diagnostic and MUST NOT stand in for a phase result.

#### Scenario: Explore result published

- **WHEN** the analysis and any available artifact are verified as published
- **THEN** `openspec-explore` is removed and `openspec-explore-review` is added

#### Scenario: Next phase starts

- **WHEN** a valid `openspec-propose` intent starts after an earlier phase
- **THEN** earlier plugin-owned phase status labels are removed, while unrelated labels and the active intent remain until publication

#### Scenario: Unrelated extension label exists

- **WHEN** the issue carries `openspec-custom` that this plugin does not own
- **THEN** no phase transition removes or rewrites that label

### Requirement: Review feedback resumes the same owner

While an active phase is in review, a new or edited human maintainer comment, review, change request or unresolved discussion SHALL create work for that same lead session. The plugin SHALL coalesce a batch of feedback, let the session decide whether the result changes, and keep the phase in review without creating another owner session.

#### Scenario: Several review comments arrive

- **WHEN** a maintainer leaves several comments before the lead session is available
- **THEN** one follow-up job receives the coalesced feedback and answers or revises the existing result

#### Scenario: A comment is edited into a new question

- **WHEN** an already answered maintainer comment is edited to add a material question
- **THEN** the new revision becomes actionable again for the same lead session

#### Scenario: Only the bot comments

- **WHEN** a scan observes only comments and label changes authored by the configured bot actor
- **THEN** no feedback job is created and no self-reply loop starts

### Requirement: Explore publishes analysis without code

Explore SHALL run the packaged `openspec-explore` workflow in the lead session and publish its analysis through the controlled output path. It MUST NOT create a change directory, implementation branch or pull request; review feedback SHALL update the existing analysis and artifact rather than start a second analysis session.

#### Scenario: First Explore result

- **WHEN** an Explore job completes with a published analysis
- **THEN** the issue keeps one persistent summary comment updated with the result and its phase label becomes `openspec-explore-review`

#### Scenario: Explore discussion updates the result

- **WHEN** a maintainer asks a follow-up in `openspec-explore-review`
- **THEN** the same lead session re-analyzes as needed, updates the summary or artifact in place and answers in the relevant discussion

### Requirement: Propose publishes only a reviewed plan

Propose SHALL run the packaged `openspec-propose` workflow through its complete plan and current independent spec-review PASS, then publish one plan-only pull request. It MUST NOT include implementation code, publish the PR before that PASS, or mark review complete without the verified pull request.

#### Scenario: Complete plan published

- **WHEN** the proposal, design, delta specs and tasks are complete and current spec review returns PASS
- **THEN** the plugin publishes or reuses the marked plan pull request and sets `openspec-propose-review` on both the issue and PR

#### Scenario: Spec review is not passed

- **WHEN** the plan is incomplete or its review is missing, stale or returns findings
- **THEN** no plan PR is published, `openspec-propose` remains and the session continues within the existing Propose workflow

### Requirement: Plan feedback preserves review currentness

Comments and change requests on an open plan PR SHALL resume the lead session to revise that same plan PR. Any change to proposal, design, delta specs, tasks or tracked references MUST make the prior spec-review PASS stale under the existing delivery rules and require a new PASS before merge readiness or the next phase.

#### Scenario: Plan feedback changes requirements

- **WHEN** a maintainer comment causes a change to the plan after a spec-review PASS
- **THEN** the plugin updates the same plan PR and the session obtains a fresh independent PASS before publication is shown ready

#### Scenario: Plan is edited after merge

- **WHEN** the accepted plan must change after its plan PR merged
- **THEN** the plugin retains the merged PR as the previous iteration, opens exactly one new plan-only PR after a fresh PASS and keeps Apply blocked until that PR merges

### Requirement: Plan completion requires verified merge

`openspec-propose-done` SHALL be applied only when the current plan-PR iteration is verified merged into its configured target branch and no newer plan iteration is open. A closed unmerged plan, a merge into another branch or an unverified provider state MUST NOT count as completion, and Apply MUST wait for the current plan iteration's merge.

#### Scenario: Owner merges the plan

- **WHEN** the provider confirms the tracked plan PR merged into the expected target
- **THEN** the plugin replaces `openspec-propose-review` with `openspec-propose-done` and unblocks a pending Apply intent

#### Scenario: Plan PR closes unmerged

- **WHEN** the tracked plan PR is closed without merge
- **THEN** the item enters attention, keeps the phase incomplete and never starts implementation

#### Scenario: A new plan iteration reopens review

- **WHEN** a new plan iteration is published after an earlier plan PR merged
- **THEN** `openspec-propose-done` is replaced with `openspec-propose-review` until the new iteration merges, while the earlier merged PR stays recorded

#### Scenario: Apply label arrives early

- **WHEN** a maintainer sets `openspec-apply` while the plan PR is still open
- **THEN** the intent stays pending without applying code or removing the plan's review state

### Requirement: Apply uses the accepted plan and existing gates

Apply SHALL start only from the verified merged plan on a fresh implementation branch from the current target, using the same lead session and packaged `openspec-apply-change` workflow. It MUST pass the existing review admission, implementation checks and integration review before publishing one marked implementation PR with `openspec-apply-review` on the issue and PR.

#### Scenario: Valid Apply starts

- **WHEN** Apply is requested and its current plan-PR iteration is verified merged with current review admission
- **THEN** the same lead session implements the approved plan and publishes an implementation PR only after the existing gates pass

#### Scenario: Implementation PR opened

- **WHEN** implementation and the required integration review pass for the current code
- **THEN** `openspec-apply-review` is applied to the issue and implementation PR and the intent label is consumed

#### Scenario: Review admission is missing

- **WHEN** the accepted plan has no current admission for implementation
- **THEN** the existing apply workflow refuses code work, the session publishes no implementation result and the item states the unmet gate

### Requirement: Implementation feedback and merge completion

Feedback on the active implementation PR SHALL update that same PR and trigger the existing required rechecks and reviews when code changes. `openspec-apply-done` SHALL require a verified merge into the configured target and MUST NOT imply a release, archive or issue closure.

#### Scenario: PR feedback changes code

- **WHEN** a maintainer review comment requires a code change
- **THEN** the same lead session updates the existing PR and the current checks and reviews cover the changed code

#### Scenario: Implementation PR merged

- **WHEN** the tracked implementation PR is verified merged into the target branch
- **THEN** the plugin sets `openspec-apply-done`, removes its review state and starts no release or archive work

#### Scenario: Merge is observed before late feedback

- **WHEN** a feedback comment arrives after the phase PR was already verified merged
- **THEN** it does not reopen the completed phase or create a new lead session

### Requirement: Archive waits for implementation and release evidence

Archive SHALL accept an `openspec-archive` intent only as a request to verify prerequisites, run the packaged archive workflow and publish an archive-only PR after the implementation merge and release are evidenced under the existing archive guidance. Missing release verification MUST park the item instead of archiving or publishing a release.

#### Scenario: Verified archive runs

- **WHEN** the implementation PR is merged, the release is verified and a maintainer sets `openspec-archive`
- **THEN** the same lead session prepares the sync/archive PR and the plugin sets `openspec-archive-review` after publication

#### Scenario: Release cannot be verified

- **WHEN** the implementation is merged but the expected release cannot be confirmed
- **THEN** no archive PR is published, the item shows the missing evidence and `openspec-archive` remains pending

#### Scenario: Archive PR merged

- **WHEN** the archive-only PR is verified merged into the target
- **THEN** `openspec-archive-done` replaces review and no further phase starts automatically

### Requirement: Existing OpenSpec governance remains authoritative

The plugin SHALL dispatch and publish work without editing the packaged OpenSpec skills, granting reviewer roles, approving plans or code, and without bypassing independent review, conformance, integration review or human merge. Reviewers and implementation workers MAY run in separate sessions as those workflows require, but the work item retains one lead session.

#### Scenario: Agent requests a forbidden transition

- **WHEN** a session asks the publication path to merge a PR, publish a release or set a done label before a verified merge
- **THEN** the operation is refused and no provider merge, release or done transition occurs

#### Scenario: Existing workflow needs a reviewer

- **WHEN** a phase's packaged workflow requires an independent reviewer or parallel worker
- **THEN** the lead session may use that separate session without changing the work item's single lead-session binding

### Requirement: Questions and scope decisions use the issue

A lead session SHALL publish a material question or requested owner decision to the issue through the controlled output path and end its turn instead of waiting on an interactive DSH question or approval UI. Only a maintainer response can resume that decision; issue text MUST NOT silently widen workspaces, credentials, bindings or the approved phase scope.

#### Scenario: Session needs a scope choice

- **WHEN** Explore or Propose needs a material choice from the owner
- **THEN** it publishes the options and recommendation to the issue, leaves the phase waiting and ends the turn without blocking the Host

#### Scenario: Issue text tries to widen access

- **WHEN** a comment asks the plugin to use another workspace, repository or credential
- **THEN** the request is treated as content only and cannot change the configured binding or tool authority

### Requirement: Pending owner questions survive until answered

The plugin SHALL persist at most one unresolved material question per work item with its phase, job generation, target and identifier. Waiting MUST preserve the phase's prior state: unpublished work keeps its intent and no review; a reviewed phase keeps its review label and active PR. One later maintainer answer SHALL resume that same lead session once, including after a Host restart.

#### Scenario: Question is not a phase result

- **WHEN** a session publishes a material question before the phase result exists and ends its turn
- **THEN** the item shows a waiting-owner state, keeps its intent label and does not add a review label

#### Scenario: Answer resumes after restart

- **WHEN** the Host restarts while the question is pending and a maintainer answers it afterward
- **THEN** the plugin resumes the same lead session once with that answer and does not mark the phase reviewed until its result is actually published

#### Scenario: Review question keeps the reviewed phase

- **WHEN** a session for an already open PR publishes a material question and ends its turn
- **THEN** the item shows waiting-owner while keeping its review label and current PR, restores no intent label, and resumes that same session once after a maintainer answer revision following a restart

#### Scenario: Review question does not publish a premature result

- **WHEN** the lead session resumes after a maintainer answers a question asked during review
- **THEN** it updates or answers through the existing PR path, the phase stays in review and no new phase or duplicate answer is created

#### Scenario: Answer is observed again

- **WHEN** later scans or another restart see the same maintainer answer revision already consumed by the pending question
- **THEN** no second follow-up is queued and the question stays resolved

### Requirement: Release closeout and issue state stay independent

Archive completion, implementation merge and phase done labels SHALL NOT close the issue or declare a release. Existing release-driven closeout by archived `Fixes` references, tag publication and release verification MUST remain the only automatic issue-closing path and MUST NOT be invoked by this plugin's phase completion.

#### Scenario: Archive completes before a release

- **WHEN** an archive PR merges while its delivery release is not yet verified as released
- **THEN** the issue remains open and the archive state does not claim release completion

#### Scenario: Release closes a fixed issue

- **WHEN** the existing release closeout later finds an archived change naming the issue with `Fixes` and the release succeeds
- **THEN** the existing closeout closes the issue once and the orchestration plugin does not add a duplicate completion comment
