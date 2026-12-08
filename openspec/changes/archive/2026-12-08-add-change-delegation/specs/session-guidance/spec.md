# Spec Delta

## ADDED Requirements

### Requirement: Change-delegation section

The OpenSpec guidance bundle SHALL register a literal always-on section named
`dsh-studio:change-delegation` that applies only to OpenSpec change work and not to implementing a
change's tasks. The section SHALL name how a user suspends it for the session, and the row's
`alwaysOn: false` switch MUST remove only this section while the six packaged skills remain
available.

#### Scenario: Fresh session

- **WHEN** a session starts in a profile where the OpenSpec row is active with default configuration
- **THEN** the assembled prompt contains the change-delegation section and the catalog still lists
  the six packaged skills

#### Scenario: Row switch

- **WHEN** the profile patch sets `alwaysOn: false` on the OpenSpec row
- **THEN** the prompt omits only the change-delegation section and the six skills remain cataloged
  and loadable

#### Scenario: Suspension

- **WHEN** the user says "stop change delegation" or "normal mode"
- **THEN** the section states that the rule is suspended for the rest of the session and names no
  command the Harness does not provide

### Requirement: Credential redaction

The section SHALL direct the lead to replace credentials, tokens, keys, and secret values in the
user's request and the gathered facts with a synthetic marker before starting `codex_subagent`, and
to tell the user which value was redacted. The request SHALL be otherwise verbatim.

#### Scenario: Request carries a token

- **WHEN** the user's request or the gathered facts contain a credential or a secret value
- **THEN** the child prompt carries a synthetic marker in its place and the lead names the redacted
  value to the user

### Requirement: Change-delegation prompt contract

The section SHALL direct the lead to gather facts and start `codex_subagent` with four parts: the
user's request in its own language (verbatim after credential redaction), a facts-only context pack,
the exact deliverable, and the Codex read-only boundary. For research the deliverable is the answer
in chat; for an agreed create or update it is the artifact text with its OpenSpec path and format.

#### Scenario: Research

- **WHEN** the user asks only for change research
- **THEN** the deliverable is a chat answer and no file path is required

#### Scenario: Artifact authoring

- **WHEN** the user agrees to create or update a change artifact
- **THEN** the deliverable is the artifact text with its OpenSpec path and format

### Requirement: Facts-only authorship

The section SHALL forbid the lead from adding its own analysis, recommendations, or design
preferences to the delegation or the returned text, and SHALL direct the lead to write that text
verbatim, fixing only paths or formatting that strict validation rejects.

#### Scenario: Artifact writing

- **WHEN** the Codex child returns change artifact text
- **THEN** the lead writes that text to the change files verbatim and adds no idea of its own

### Requirement: Delegation fallback

The section SHALL direct the lead to do the stage itself when the Codex child fails, is not signed
in, names an unknown model, hits a limit or timeout, or returns no usable answer, and to state the
fallback in one line. In the fallback the lead MAY analyze and propose a design that preserves the
user's stated requirements and the gathered facts, and MUST NOT attribute that work to Codex.

#### Scenario: Codex unavailable

- **WHEN** the child fails, is not signed in, names an unknown model, hits a limit or timeout, or
  returns no usable answer
- **THEN** the lead does the stage itself, states the fallback, and may propose a design that
  preserves the stated requirements and facts

#### Scenario: Codex unavailable before architecture

- **WHEN** no Codex answer exists before the design decision
- **THEN** the fallback design keeps the user's stated requirements and facts and the lead names the
  fallback

### Requirement: External review boundary

The section SHALL route every change review through the workflows engine and SHALL forbid the lead
from self-reviewing or writing a PASS. A retryable reviewer failure SHALL use the configured
reviewer fallback; a terminal ERROR, such as invalid output, SHALL leave the change unapproved, be
reported, and not be retried on the fallback. An unavailable reviewer chain SHALL stop the work with
a report instead of a self-approval.

#### Scenario: Review

- **WHEN** a change reaches review
- **THEN** the lead starts or resumes the workflows review and writes no verdict itself

#### Scenario: Retryable failure

- **WHEN** the reviewer fails with a retryable error
- **THEN** the workflows engine hands the round to the configured fallback reviewer

#### Scenario: Terminal error

- **WHEN** the reviewer returns a terminal ERROR or invalid output
- **THEN** the change stays unapproved, the failure is reported, and no fallback or self-approval
  writes a PASS

### Requirement: Change-delegation model stays configuration

The section SHALL NOT name a model. It SHALL say that the model is the one configured for the Codex
route, so changing the model does not edit the rule.

#### Scenario: Model swap

- **WHEN** the Codex route model changes in the setup defaults or a profile patch
- **THEN** the rule text is unchanged and the next delegation uses the new model

## MODIFIED Requirements

### Requirement: Bounded prompt cost

Each always-on contribution SHALL NOT exceed the estimated-token budget documented for it: the
working-principles contract is bounded at 1575 estimated tokens, the RTK rule at 300, the Serena rule
at 200, the change-delegation rule at 400, and the answer-page trigger at 150. One estimated token is
one quarter of the packaged text's UTF-8 byte count. Repository validation MUST fail when a
contribution exceeds its budget, reporting the owning plugin and the measured size, so a later edit
cannot silently raise the cost of every session.

#### Scenario: Within budget

- **WHEN** repository validation reads each packaged always-on contribution
- **THEN** it passes, and the plugin documentation states the measured size of each contribution

#### Scenario: Over budget

- **WHEN** an edit grows an always-on contribution past its documented budget
- **THEN** validation fails and reports the owning plugin and the measured size
