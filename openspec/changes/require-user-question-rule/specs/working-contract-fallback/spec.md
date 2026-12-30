# Spec Delta

## ADDED Requirements

### Requirement: Universal decision-question rule

The always-on section SHALL require decision questions to use `ask_user_question` when callable, with a self-contained card, verified realistic options and benefit/cost descriptions, a recommended first option with `(Recommended)` and rationale, no invented choices, and no consent from unsubmitted preselection, skip or pending; without the tool it SHALL require the same structure as text.

#### Scenario: Decision uses native card

- **WHEN** a user decision, preference or missing fact needs an answer and `ask_user_question` is callable
- **THEN** the guidance requires calling the tool instead of writing the question as ordinary chat text
- **AND** the card contains the question and recommendation rationale, usually 2–3 realistic verified options with each option's benefit and cost, the recommended option first with `(Recommended)`, `multi_select` only for combinable choices, and free text for an unlisted choice

#### Scenario: Unknown facts have no invented choices

- **WHEN** an option or recommendation depends on an unverified fact
- **THEN** the guidance forbids inventing an option or recommendation
- **AND** it allows stating why only the user can choose

#### Scenario: Preselection, skip and pending are not consent

- **WHEN** a recommended option starts preselected, the user skips a question, or the timed wait returns `pending`
- **THEN** the guidance does not treat that state as an answer or consent

#### Scenario: Tool is unavailable

- **WHEN** `ask_user_question` cannot be called
- **THEN** the guidance requires the same self-contained options, tradeoffs and recommendation as structured chat text

#### Scenario: No extra approvals

- **WHEN** the work is already authorized and no user question is needed
- **THEN** the rule requires neither a question nor an additional approval

#### Scenario: Active workflow forbids questions

- **WHEN** an active workflow controls whether a user question may be asked, for example by denying `ask_user_question`
- **THEN** the workflow remains authoritative on whether to ask
- **AND** the universal rule applies only to questions that are actually asked

## MODIFIED Requirements

### Requirement: Fallback contract precedence and budget

The bundle SHALL register one default-on section containing the universal decision-question rule and fallback guardrails. The question rule SHALL apply in every workflow; active workflow guidance SHALL otherwise win and remains authoritative on whether a question is allowed. The section MUST NOT include OpenSpec, Workflows, goal, checkpoint or interface rules, and its rendered text with footer MUST stay within 1,600 bytes and 400 estimated tokens.

#### Scenario: OpenSpec workflow active

- **WHEN** an OpenSpec skill is loaded
- **THEN** its delivery guidance is authoritative except the universal decision-question rule still governs how a needed question is presented
- **AND** the fallback guardrails add no OpenSpec procedure of their own

#### Scenario: Session without an active workflow

- **WHEN** a session starts with the working-principles row active and no OpenSpec workflow loaded
- **THEN** the prompt contains the universal decision-question rule and the fallback scope, evidence and worktree rules

#### Scenario: Contract budget exceeded

- **WHEN** an edit grows the rendered working-principles section or footer beyond the documented budget
- **THEN** repository validation or the plugin test fails and reports the measured size

### Requirement: Fallback safety rules

The fallback SHALL require staying within the user's request and asking before scope expansion, destructive action, external publication or irreversible choice; requiring observed evidence; and using an isolated worktree while protecting secrets and data. Material-ambiguity questions follow the universal decision-question rule.

#### Scenario: Unapproved scope expansion

- **WHEN** the work needs a new outcome, destructive action or external publication
- **THEN** the fallback requires the user's decision before the action

#### Scenario: Material ambiguity

- **WHEN** a real choice changes scope or acceptance and cannot be verified from the workspace
- **THEN** the fallback asks one question with verified options, each option's benefit and cost, and a recommended first option with a rationale

#### Scenario: Claim without evidence

- **WHEN** a task result has not been observed from an executed check or checked artifact
- **THEN** the fallback forbids reporting it as verified

### Requirement: Fallback opt-out and suspension

The plugin's `alwaysOn: false` setting SHALL remove the always-on section, including the universal decision-question rule and fallback contract, while leaving `verify-change` cataloged and loadable. Disabling the row or uninstalling the plugin SHALL remove both the section and the skill. The footer SHALL state how the user suspends the always-on section for the session.

#### Scenario: Always-on disabled

- **WHEN** the row sets `alwaysOn: false`
- **THEN** the prompt omits the universal decision-question rule and fallback contract, and `verify-change` remains available

#### Scenario: Row disabled

- **WHEN** the row is disabled or uninstalled
- **THEN** neither the always-on section nor the skill is present
