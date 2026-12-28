# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded evidence with explicit coverage

The Host SHALL deterministically reduce session-query data, checkpoints and change artifacts into
one size-bounded digest. It MUST distinguish direct owner feedback from system events, exclude
inherited duplicates, and report examined, empty, missing, unreadable and truncated evidence by
source. It MUST NOT read Workflows review records or parse portable approvals. The agent MUST NOT
receive full transcripts.

#### Scenario: Evidence expires during the retention period

- **WHEN** checkpoints remain readable and session examples exceed the digest limit
- **THEN** the digest preserves supported observations, identifies omitted examples, and stays
  within the limit
