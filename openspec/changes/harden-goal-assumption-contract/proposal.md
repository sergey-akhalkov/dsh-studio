# Proposal

## Why

Five real task-review rounds on the archived `add-recommended-autonomy` and `add-autonomy-loop`
changes did not converge. Every incremental fix closed the reviewer's previous examples and opened a
new P0 of the same class: findings moved 9 → 10 → 5 → 6 → 9. The root cause is not an individual
branch. The plugin infers intent from free text: it guesses whether a message is a status request,
whether a grant covers an action, and whether a late answer was revoked. Word lists and substring
heuristics cannot decide those questions safely, and the resulting P0s are security and
state-persistence defects: a read-only grant can authorize a mutation, an explicit denial can
authorize an action, and a revoked assumption can resume the goal.

## What Changes

- **Structured grants only.** A `granted` classification is accepted only when a dated entry in
  `.dsh/goal-continuity/grants.json` carries the exact question and recommended option text and a
  `resource` that appears as a whole token in the question; its `action` is a required description
  and never widens the authorization. Prose grants in
  `AGENTS.md` and verb lists no longer authorize an assumption; the owner migrates them to
  `grants.json`. **BREAKING** for profiles that rely on prose grants.
- **Deterministic decision scope.** An assumption is bound to its ask call, turn, and goal epoch. Any
  direct user message after the assumption revokes it; there is no status-query exception. A late
  answer is accepted only in the turn that recorded it; a new turn needs a fresh answer. The
  `informationalDirectMessage` classifier is removed.
- **No heuristic revocation.** `hostDecisionMerges` never carries an answer across a turn unless the
  same pending ask is still current and unrevoked. A confirmation is a normal message, not a
  revocation, and an explicit revocation always wins.
- **Grant revalidation stays.** Before confirming a `granted` assumption, the host re-reads the
  structured grant and requires the same dated entry; a changed or withdrawn grant withholds.
- The docs, the assumption record, and the setup defaults describe the structured grant path; the
  `granted` classification keeps its existing `resource` value, but the host's check is
  deterministic.

## Capabilities

### New Capabilities

- none.

### Modified Capabilities

- `goal-continuity`: question review evidence, assumption policy, grant revalidation, decision trust
  and revocation, checkpoint merge, and evidence stop change to the structured contract.

## Impact

- `packages/plugin-goal-continuity/src/host/index.ts`: grant parsing and matching, assumption
  eligibility, `informationalDirectMessage`, `hostDecisionMerges`, and the revocation paths.
- `packages/plugin-goal-continuity/test/**`: regression tests for the structured grant and decision
  scope; the existing fixtures that relied on prose or word-list grants change.
- Generated output: `packages/plugin-goal-continuity/lib/**`, `packages/setup/node_modules/**` (via
  `pnpm build`/`pnpm gen`).
- Users: profiles with prose grants must add a `grants.json` entry; a status message no longer
  preserves an assumption. The archived-change re-reviews and the honest `v0.12.0` audit cutoff
  depend on this change.
