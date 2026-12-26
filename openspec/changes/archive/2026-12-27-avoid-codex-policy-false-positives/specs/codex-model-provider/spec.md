## MODIFIED Requirements

### Requirement: Failure diagnostics and no silent fallback

The adapter SHALL fail a turn with a safe diagnostic when the CLI is missing, authentication fails,
the model or effort is invalid, the protocol or process fails, a live thread resume fails, or the
provider refuses the turn under its cybersecurity policy. An explicit Codex `cyberPolicy` failure
SHALL produce the machine-readable failure code `CYBER_POLICY`. The adapter MUST NOT silently fall
back to the external provider, another model, or another Codex version.

#### Scenario: Not logged in

- **WHEN** the app-server returns an authentication failure
- **THEN** the child turn fails with the existing login remedy and no external fallback starts

#### Scenario: Protocol failure

- **WHEN** the app-server protocol or process fails
- **THEN** the child turn fails with a safe diagnostic, the process is disposed, and no retry starts

#### Scenario: Explicit cybersecurity policy refusal

- **WHEN** the app-server returns a failed turn with `codexErrorInfo` equal to `cyberPolicy`
- **THEN** the adapter emits a terminal error with failure code `CYBER_POLICY` and a safe diagnostic identifying the policy refusal
- **AND** the failure remains distinguishable when the native DSH child diagnostic carries only the failure code and optional HTTP status
- **AND** the adapter starts no additional turn and selects no alternative provider, model, or Codex version

#### Scenario: Policy refusal after partial progress

- **WHEN** Codex reports a cybersecurity policy refusal after emitting reasoning, command progress, partial answer text, or usage
- **THEN** the terminal result remains a failed turn with code `CYBER_POLICY`
- **AND** previously emitted progress and available usage retain their existing projection
- **AND** partial output does not turn the failure into a successful completion

#### Scenario: Other access failures retain their meaning

- **WHEN** Codex reports `unauthorized`, `sandboxError`, `misalignmentPolicyViolation`, or another failure without an explicit `cyberPolicy` classification
- **THEN** the adapter preserves the applicable failure handling and does not emit `CYBER_POLICY`
- **AND** an authentication failure retains its existing credential diagnostic and login remedy

#### Scenario: Provider limits remain distinct

- **WHEN** Codex reports a usage limit, exhausted session budget, context limit, or service failure
- **THEN** the adapter preserves the applicable limit or service handling and does not classify the failure as `CYBER_POLICY`

#### Scenario: Unclassified failure remains unclassified

- **WHEN** the app-server supplies an unknown or missing error classification
- **THEN** the adapter does not infer a cybersecurity policy refusal from free-form error text, prompt content, or the shared `access-policy` category

#### Scenario: Policy diagnostic protects sensitive data

- **WHEN** the adapter produces a diagnostic for a cybersecurity policy refusal
- **THEN** the diagnostic identifies the failure through bounded provider facts and the stable failure code
- **AND** it contains no raw provider response body, reviewed content, prompt text, credentials, or tokens

#### Scenario: Cancellation remains authoritative

- **WHEN** the model request is cancelled while the adapter is handling a failed Codex turn
- **THEN** the existing cancellation and disposal rules remain authoritative and the adapter starts no replacement turn
