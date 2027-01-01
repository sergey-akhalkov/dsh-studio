# working-contract-fallback Specification

## Purpose
Keeps a minimal always-on fallback contract and the on-demand verify-change skill for work done without an active OpenSpec workflow.

## Requirements

### Requirement: Fallback contract precedence and budget

The bundle SHALL register one default-on section with the universal decision-question rule and fallback guardrails. The question rule SHALL apply in every workflow and govern presentation of any allowed question; active workflow guidance SHALL otherwise win and decide whether a question is allowed. The section MUST NOT include OpenSpec, Workflows, goal, checkpoint or interface rules, and its rendered text with footer MUST stay within 2,000 bytes and 500 estimated tokens.

#### Scenario: OpenSpec workflow active

- **WHEN** an OpenSpec skill is loaded
- **THEN** its delivery guidance is authoritative except the universal decision-question rule still governs the presentation of questions the workflow allows
- **AND** the fallback guardrails add no OpenSpec procedure of their own

#### Scenario: Session without an active workflow

- **WHEN** a session starts with the working-principles row active and no OpenSpec workflow loaded
- **THEN** the prompt contains the universal decision-question rule and the fallback scope, evidence and worktree rules

#### Scenario: Contract budget exceeded

- **WHEN** an edit grows the rendered working-principles section or footer beyond the documented budget
- **THEN** repository validation or the plugin test fails and reports the measured size

### Requirement: Fallback safety rules

The fallback SHALL require staying within the user's request and asking before scope expansion, destructive action, external publication outside the project's documented release flow, or irreversible choice; requiring observed evidence; and using an isolated worktree while protecting secrets and data. Material-ambiguity questions follow the universal decision-question rule. Routine alpha and RC releases under the project's documented release-channel policy are authorized work, not unapproved publication.

#### Scenario: Unapproved scope expansion

- **WHEN** the work needs a new outcome, a destructive action, or external publication outside the project's documented release flow
- **THEN** the fallback requires the user's decision before the action

#### Scenario: Authorized test release

- **WHEN** the project's documented release-channel policy authorizes agent-released alpha or RC versions and the work needs such a test release
- **THEN** the fallback does not require a separate approval for that release

#### Scenario: Material ambiguity

- **WHEN** a real choice changes scope or acceptance and cannot be verified from the workspace
- **THEN** the fallback asks one focused question and applies the universal decision-question rule, with verified options, benefit and cost, and a grounded recommendation only when available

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

The plugin's `alwaysOn: false` setting SHALL remove the always-on section, including the universal decision-question rule and fallback contract, while leaving `verify-change` cataloged and loadable. Disabling the row or uninstalling the plugin SHALL remove both the section and the skill. The footer SHALL state how the user suspends the always-on section for the session.

#### Scenario: Always-on disabled

- **WHEN** the row sets `alwaysOn: false`
- **THEN** the prompt omits the universal decision-question rule and fallback contract, and `verify-change` remains available

#### Scenario: Row disabled

- **WHEN** the row is disabled or uninstalled
- **THEN** neither the always-on section nor the skill is present

### Requirement: Universal decision-question rule

The always-on section SHALL require one focused question when an unverifiable choice changes scope or acceptance, using `ask_user_question` when callable with a self-contained card, verified options and grounded recommendation only when supported, no invented choices, and no answer or consent from unsubmitted preselection, skip or pending; without the tool it SHALL require the same structure as text.

#### Scenario: Decision uses native card

- **WHEN** an unverifiable choice changing scope or acceptance requires a focused question and `ask_user_question` is callable
- **THEN** the guidance requires calling the tool instead of writing the question as ordinary chat text
- **AND** the card is self-contained and carries one focused question, or a user-requested batch
- **AND** when real verified options exist, the card offers usually 2–3 options with each option's benefit and cost, uses `multi_select` only for combinable choices, and lets free text cover an unlisted answer
- **AND** when a recommendation is grounded, the card puts it first with `(Recommended)` and its rationale

#### Scenario: Known options without a grounded recommendation

- **WHEN** verified options exist but no preference is grounded in the user's goals or constraints
- **THEN** the guidance keeps the options and their benefit and cost
- **AND** it omits the recommendation and does not invent one

#### Scenario: Open-ended question

- **WHEN** no verified options exist for a needed question
- **THEN** the guidance allows asking through the card without options or recommendation instead of inventing them
- **AND** it allows stating why only the user can choose

#### Scenario: Preselection, skip and pending are not answers or consent

- **WHEN** a recommended option starts preselected, the user skips a question, or the timed wait returns `pending`
- **THEN** the guidance treats that state as neither an answer nor consent

#### Scenario: Tool is unavailable

- **WHEN** `ask_user_question` cannot be called
- **THEN** the guidance requires the same self-contained question structure as chat text, without invented options or recommendation

#### Scenario: No extra approvals

- **WHEN** the work is already authorized and no user question is needed
- **THEN** the rule requires neither a question nor an additional approval

#### Scenario: Active workflow forbids questions

- **WHEN** an active workflow controls whether a user question may be asked, for example by denying `ask_user_question`
- **THEN** the workflow remains authoritative on whether to ask
- **AND** the universal rule applies only to questions that are actually asked
