# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded prompt cost

Each always-on contribution SHALL stay within its documented budget: fallback contract with footer
1,600 UTF-8 bytes and 400 estimated tokens; RTK 300; change-delegation 800 bytes and 200 tokens;
answer-page 150. One estimated token is one quarter of the rendered UTF-8 byte count.
Validation or the owning plugin's test MUST fail over budget and report the owner and size.

#### Scenario: Within budget

- **WHEN** validation measures each packaged always-on contribution after rendering
- **THEN** it passes and reports each measured size

#### Scenario: Over budget

- **WHEN** an edit grows an always-on contribution past its documented budget
- **THEN** validation fails and reports the owning plugin and the measured size

### Requirement: Workspace instruction budget

The repository's workspace instruction file SHALL NOT exceed a documented budget of 16,000 bytes,
roughly 4,000 estimated tokens at the repository's bytes-per-four convention, and `validate:repo`
MUST fail above that budget, reporting the owning file and the measured size. The audit that moves
duplicated detail to its owning documentation remains an owner/repository task; the
working-principles bundle no longer ships an `instruction-budget` skill.

#### Scenario: Within budget

- **WHEN** `validate:repo` runs with the workspace instruction file at or below the budget
- **THEN** the check passes and the documentation states the budget and the measured size

#### Scenario: Over budget

- **WHEN** the workspace instruction file grows past the budget
- **THEN** `validate:repo` fails and names the file and the measured size

#### Scenario: Audit reports duplication

- **WHEN** a repository instruction audit is performed for the workspace instruction file
- **THEN** it reports the measured size against the budget and lists the lines that duplicate the repository, its documentation, or its architecture

#### Scenario: Audit moves instead of deleting

- **WHEN** the audit proposes removing a line that carries a fact found nowhere else
- **THEN** it proposes the destination that will hold the fact and moves it there

#### Scenario: Catalog entry only

- **WHEN** the working-principles plugin's skill catalog is listed
- **THEN** it contains `verify-change` and no `instruction-budget` skill

### Requirement: Change-delegation section

The bundle SHALL register literal always-on section `dsh-studio:change-delegation` for OpenSpec
change work only. It SHALL point to delivery guidance: lead authors, Codex may research, reviewer
is fresh and never the author, secrets are redacted. It MUST NOT mention Workflows or let Codex
author the plan it reviews. It SHALL name suspension; `alwaysOn: false` removes only this section;
max 800 UTF-8 bytes and 200 estimated tokens.

#### Scenario: Fresh session

- **WHEN** a session starts in a profile where the OpenSpec row is active with default configuration
- **THEN** the prompt contains the short change-delegation pointer and the catalog still lists the
  six packaged skills

#### Scenario: Row switch

- **WHEN** the profile patch sets `alwaysOn: false` on the OpenSpec row
- **THEN** the prompt omits only the change-delegation section and the six skills remain cataloged
  and loadable

#### Scenario: Suspension

- **WHEN** the user says "stop change delegation" or "normal mode"
- **THEN** the section states that Codex delegation is suspended for the rest of the session and
  names no command the Harness does not provide

#### Scenario: Author and reviewer separation

- **WHEN** the pointer is read
- **THEN** it says the reviewer is a fresh non-author session and never the plan's author

#### Scenario: No Workflows dependency

- **WHEN** the pointer is read
- **THEN** it names no Workflows review, service, command or record

## REMOVED Requirements

### Requirement: Delegation guidance

**Reason**: Detailed delegation, team-board and parallel-lane rules move to the OpenSpec delivery guidance and are not part of the universal fallback.

**Migration**: Follow the delivery guidance's lane and worktree rules for OpenSpec work; use the short fallback for adhoc work.

### Requirement: Goal-round wait handling

**Reason**: Goal-round waiting policy is goal-plugin behavior, not a universal fallback rule, and is removed from the working contract.

**Migration**: Keep goal-loop runtime behavior in the goal plugins; no replacement text is added to the fallback.

### Requirement: Goal blocker and completion evidence

**Reason**: The long goal policy no longer belongs in the always-on fallback contract.

**Migration**: Keep goal runtime enforcement in the goal plugins; the fallback requires only observed evidence for claims.

### Requirement: Goal round-cap discipline

**Reason**: Goal creation policy is not part of the minimal fallback contract.

**Migration**: Keep the native goal service's default behavior; do not restore the removed contract clause.

### Requirement: Goal guidance stays in the bounded contract

**Reason**: The fallback contract no longer carries goal guidance.

**Migration**: Any future goal-specific prompt guidance belongs to the goal plugin, not working-principles.

### Requirement: Standing grant ledger

**Reason**: The minimal fallback does not define a separate grant ledger.

**Migration**: Keep user authorization in the session or repository mechanism that owns it; do not restore the contract clause.

### Requirement: Means versus scope

**Reason**: The detailed scope classification moves to Explore and Propose and is removed from the always-on fallback.

**Migration**: Use the OpenSpec proposal/tasks rules for scope decisions and the fallback's one-line scope guard for adhoc work.

### Requirement: Block review guidance

**Reason**: The goal block-review protocol is not part of the fallback contract.

**Migration**: Keep the goal-review behavior in the goal plugin; do not restore the contract clause.

### Requirement: Plan checkpoint guidance

**Reason**: Multi-file approval and checkpoint policy is not part of the minimal fallback and moves to OpenSpec plan approval.

**Migration**: Approve the OpenSpec plan; an approved `tasks.md` covers its listed tasks without per-task approval.

### Requirement: Interface design skill

**Reason**: The working-principles bundle is reduced to the fallback contract and `verify-change`; interface design is no longer a packaged skill here.

**Migration**: Apply the interface criteria in the OpenSpec propose/design guidance when designing visible behavior.

### Requirement: Interface design content contract

**Reason**: The interface-design skill is removed from this bundle.

**Migration**: Keep the useful first-use and failure/recovery criteria in the OpenSpec delivery guidance.

### Requirement: Interface design review output

**Reason**: The interface-design skill is removed from this bundle.

**Migration**: Use the OpenSpec design and review guidance for interface findings.

### Requirement: Interface design skill boundaries

**Reason**: The interface-design skill is removed from this bundle.

**Migration**: One always-on fallback and `verify-change` remain; detailed interface criteria are loaded with OpenSpec guidance.

### Requirement: Goal as the work unit

**Reason**: Goal creation and checkpoint policy is removed from the working-principles contract.

**Migration**: Goal-loop plugins keep their runtime behavior; no universal goal prompt clause remains.

### Requirement: Work checkpoint guidance

**Reason**: Checkpoint and lane protocol belongs to the removed orchestration model and is not part of the fallback.

**Migration**: Use the OpenSpec task lanes and review tasks; do not restore the Workflows checkpoint protocol.

### Requirement: Plan work streams

**Reason**: The detailed lane plan is now OpenSpec delivery guidance, not an always-on fallback rule.

**Migration**: Follow the delivery guidance's lane shape and worktree rules in OpenSpec changes.

### Requirement: Bottleneck reflection guidance

**Reason**: The checkpoint bottleneck protocol is removed with the old orchestration contract.

**Migration**: Track blockers in the active plan and review records; no fallback checkpoint clause remains.

### Requirement: Pending question policy

**Reason**: Goal-round pending-question policy is not part of the minimal fallback contract.

**Migration**: Keep question waiting in the question tool and its own plugin; OpenSpec scope questions follow Explore/Propose guidance.

### Requirement: A question never ends a turn

**Reason**: The broad question-turn policy is removed from the fallback contract.

**Migration**: Use the active workflow's rules; do not restore the removed always-on clause.

### Requirement: Configuration over hard-coded knobs

**Reason**: The implementation-configuration rule is not part of the fallback contract.

**Migration**: Use repository-specific guidance when exposing an operational knob; no fallback clause remains.

### Requirement: Verification cost per round

**Reason**: The detailed verification cadence moves to the OpenSpec delivery guidance and is not part of the minimal fallback.

**Migration**: Follow the delivery guidance's narrow per-task checks and one final full gate.

### Requirement: Effective default policy in the prompt

**Reason**: The working contract no longer registers goal pending-policy variables or renders a default policy.

**Migration**: Use the question tool's own policy and goal-plugin behavior; do not restore the removed contract interpolation.

### Requirement: Credential redaction

**Reason**: Detailed Codex delegation rules move to the plugin-owned OpenSpec delivery guidance; the short always-on pointer retains the redaction instruction.

**Migration**: Follow the delivery guidance and Explore handoff for Codex calls; redact secrets and never attribute fallback work to Codex.

### Requirement: Change-delegation prompt contract

**Reason**: Codex no longer authors the plan under the default rule; the reviewer is a separate session and the detailed handoff belongs to delivery guidance.

**Migration**: Lead authors the plan; Codex may research or review in a fresh read-only session.

### Requirement: Facts-only authorship

**Reason**: The default author is the lead, not Codex; the old verbatim authoring rule is removed.

**Migration**: Lead writes and repairs the plan; reviewer returns findings without editing.

### Requirement: Delegation fallback

**Reason**: The detailed authoring fallback is removed with the old always-on delegation contract.

**Migration**: If Codex is unavailable, the lead may author and use an independent non-Codex session for review; record unavailable review honestly.

### Requirement: External review boundary

**Reason**: Reviews no longer route through the removed Workflows engine.

**Migration**: Use independent fresh reviewer sessions and commit Markdown review records under `openspec/changes/<name>/reviews/`.

### Requirement: Change-delegation model stays configuration

**Reason**: The short pointer no longer governs model selection.

**Migration**: Keep model selection in the native Codex route configuration; the guidance does not name a model.

### Requirement: Always-on batch review dispatch

**Reason**: Workflows review dispatch no longer exists.

**Migration**: Follow the delivery guidance's explicit spec, lane and integration review tasks and records.

### Requirement: Always-on lane worktree review

**Reason**: Workflows lane review dispatch no longer exists.

**Migration**: The lane review task in `tasks.md` and the delivery guidance cover lane review from the lane worktree.

### Requirement: Laser focus

**Reason**: Multi-change capacity policy is removed from the universal fallback contract.

**Migration**: Select work by the user's request and the active plan; do not restore the capacity clause.

### Requirement: Productive use of available capacity

**Reason**: Capacity-maximizing policy is removed from the fallback contract.

**Migration**: Parallelize only independent OpenSpec lanes as directed by delivery guidance.

### Requirement: Avoidable idle time

**Reason**: The always-on anti-idle policy is removed with the old orchestration contract.

**Migration**: No fallback requirement; do not require extra workers or speculative work.
