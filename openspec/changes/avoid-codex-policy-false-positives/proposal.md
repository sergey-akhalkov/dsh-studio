# Proposal

## Why

Three consecutive independent Codex reviews of an ordinary workspace coordination
change ended with `cyber_policy` refusals. The adapter lost the specific failure
code, and the parent agent repeatedly requested the same review after receiving
`UNKNOWN`.

The incident also exposed an opportunity to make legitimate engineering reviews
more precise. The existing instructions combine broad security terminology,
general reproduction guidance, and potentially extensive exploratory execution.
The available evidence does not establish which part of the review triggered
the refusal.

## What Changes

- Frame every bundled review around the actual engineering objective, supported
  deployment, expected application behavior, and observable acceptance criteria.
  Make the distinction between reviewing a specification, verifying an
  implementation, and checking an integration explicit.
- Make whole-spec reviews primarily an examination of requirements, scenarios,
  design decisions, and implementation feasibility. Prefer direct evidence from
  the reviewed artifacts and relevant source contracts. Reserve executable
  checks for concrete questions that cannot be resolved through inspection.
- Prefer existing repository tests, isolated fixtures, and deterministic
  application-level assertions when implementation or integration reviews need
  executable evidence. Keep additional investigation proportional to the
  specific defect under examination.
- Describe risk posture through concrete application invariants and supported
  state transitions. For example, a workspace coordination review should verify
  which sessions may receive newly published questions after a workspace change
  and which previously accepted messages remain available.
- Preserve the existing threat model, security and data-loss criteria,
  reproduction requirements, P0/P1 thresholds, and complete review scope.
  Retain explicit security terminology wherever it describes a real requirement
  or finding. Do not conceal review objectives, suppress evidence, or weaken
  safeguards to influence provider classification.
- Remove redundant instructions and unnecessary repetition of investigation
  output while preserving required artifacts, relevant evidence, prior findings,
  digest binding, and reviewer thread continuity.
- Preserve a distinct `CYBER_POLICY` failure code from the Codex app-server
  response through the native DSH child result. Distinguish it from authentication
  failures, sandbox failures, quota exhaustion, and unclassified provider errors
  without exposing raw provider responses.
- Treat an explicit cybersecurity policy refusal as a permanent review failure
  for the affected review inputs. Prevent automatic retries, fallback dispatch,
  and repeated agent-initiated starts against unchanged inputs. Preserve the
  failed record and keep the approval gate closed.
- Replace generic retry advice with actionable guidance explaining the provider
  decision, the affected review, and how to inspect whether the requested work
  accurately reflects its legitimate engineering purpose. Allow a deliberate
  new review after the underlying issue has been addressed.
- Document how authors can prepare precise reviewable changes and how operators
  can investigate suspected false positives through supported provider
  channels. Separate confirmed failure information from hypotheses about
  provider classification.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `codex-model-provider` — Preserve a specific, safe, machine-readable policy
  refusal code through native model execution while retaining one turn per
  request, credential protection, and the prohibition on silent fallback.
- `workflows` — Define phase-appropriate review instructions, proportional
  evidence gathering, application-specific risk posture guidance, and permanent
  policy refusal handling across review execution, settlement, admission, and
  operator guidance. Preserve review completeness, reviewer identity, thread
  continuity, and approval requirements.

## Impact

- The maintained Codex adapter fork in `packages/plugin-codex-subagent` and its
  protocol regression tests.
- The three bundled review instructions in
  `packages/plugin-workflows/assets/reviews/`, the shared review rubric,
  subagent result handling, failure classification, scheduling, persisted review
  state, and review status guidance.
- Review authoring and troubleshooting documentation, including
  `docs/workflows.md` and `docs/codex-subagent.md`.
- Regression coverage using sanitized provider failure fixtures and a
  representative workspace coordination change. Verify that legitimate
  application behavior receives complete review, demonstrated safety defects
  retain their severity, policy refusals stop repeated dispatch, and genuine
  transient failures retain their configured retry and fallback behavior.
- The generated setup bundle receives the updated plugin behavior through the
  existing generation and release process. No new dependency, DSH core change,
  model substitution, or reviewer configuration change is required.
