# Proposal

## Why

The owner needs to know which changes would reduce the cost of obtaining a verified engineering result
while preserving quality and execution speed. Existing session trajectories already expose most of the
consumption and outcome evidence needed for a daily investigation, but the setup has no recurring
process that evaluates recoverable expenditure, identifies consequential measurement gaps, and verifies
the effect of completed optimizations.

## What Changes

- Add `tokenomics` to the backlog registry as a discovery job with the `backlog-tokenomics` skill,
  disabled by default, scheduled daily at 04:00 UTC, with cap 1.
- Run each scheduled investigation in a fresh Harness session in the existing automation checkout.
  Use the installed `openspec-explore` method for the read-only causal investigation.
- Add a bounded, read-only `tokenomics_evidence` Host tool that collects measurements from the bound
  main project through the project-scoped evidence source shared with
  `add-performance-tuning-automation`.
- Distinguish confirmed provider charges (`billed`), owner-tariff estimates (`estimated`), and native
  resource consumption (`resource`). Preserve measurement coverage and unknown values throughout
  collection, ranking, and publication.
- Support optional machine-local tariff configuration in `.dsh/tokenomics.json`, independent of the
  backlog registry. Calculate estimated costs from uncached input, cache reads, cache writes, and
  output using the applicable provider, model, and tariff interval.
- Use `CostPerVerifiedResult` as the primary effectiveness metric. Include attributable unsuccessful
  attempts, retries, delegated work, and rework. Evaluate comparable cohorts over seven to thirty days
  and use current daily exposure to select opportunities.
- Rank candidates by conservative recoverable daily expenditure. Require evidence that completion
  quality, verification, execution speed, and owner autonomy are preserved.
- Publish at most one app-authored finding per fixed observation window with the `tokenomics` label.
  Prefer a verified optimization. Permit a specific measurement request when missing evidence blocks
  a decision about observed consumption. Otherwise retain a private report.
- Investigate child-session cost attribution as the first measurement candidate. A seven-day
  investigation found 53 unlinked child sessions accounting for 252,148,939 recorded tokens.
- Reconcile findings with existing issues, pull requests, active OpenSpec changes, and related
  performance investigations. Preserve the selected finding across retries, comments, and reopens.
- Verify completed optimizations against comparable subsequent observations and report the
  investigation's own resource consumption separately.
- Preserve the existing owner approval boundary, GitHub App identity, dedicated checkout, publication
  sanitizer, and backlog activation restriction associated with issue #55.

Refs #55

## Capabilities

### New Capabilities

- `tokenomics`: scheduled cost investigations, component-level usage accounting, measurement modes,
  tariff applicability, cost per verified result, candidate ranking, quality and speed guardrails,
  measurement gaps, publication selection, recurrence, and subsequent verification.

### Modified Capabilities

- `backlog-automation`: add the disabled tokenomics discovery default, its conditional prerequisites,
  read-only investigation protocol, and one-finding-per-window publication rule. Synchronize this
  delta after `add-backlog-automation` supplies the parent capability in the main specs.

## Impact

- `packages/plugin-backlog/` gains a registry default, a bundled investigation skill, conditional
  prerequisite checks, the tokenomics evidence tool, tariff interpretation, cost accounting,
  candidate selection, private window decisions, and associated tests.
- `packages/plugin-observability/` supplies existing trajectory, episode, outcome, distribution,
  scorecard, and coverage calculations through an internal read-only integration boundary. Its public
  report, dashboard, configuration, event semantics, and persistence contract remain unchanged.
- `packages/plugin-workflows/` remains authoritative for available workflow and review evidence.
  Existing session trajectories supply model routes and recorded usage. The change introduces no
  general instrumentation requirement.
- `.dsh/tokenomics.json` becomes an optional, git-ignored, owner-managed configuration in the main
  checkout. No tariff values, billing credentials, or commercial terms ship with the setup.
- `packages/setup/` receives regenerated, vendored plugin output during implementation. The backlog
  row and the new job remain disabled by default.
- `docs/plugins.md` and `docs/backlog-automation.md` document activation, measurement modes, tariff
  configuration, evidence interpretation, limitations, publication behavior, and rollback.
- `add-backlog-automation` supplies the parent capability. Reconcile overlapping registry requirements
  with other accepted backlog changes before synchronization.
- `add-performance-tuning-automation` and this change are both unimplemented. Coordinate their shared
  evidence collection and window-decision contracts before implementation while preserving independent
  rankings and publication allowances.
- The owner provisions the currently absent `tokenomics` label. The backlog row must remain disabled
  until issue #55 is closed. This change does not resolve that issue.
- No additional scheduler, publisher, monitor, dashboard, external account, billing integration,
  persistent metrics store, release request, or version bump is introduced.
