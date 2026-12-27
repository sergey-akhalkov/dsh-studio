# Proposal

## Why

The OpenSpec flow has no dependable execution contract. The always-on working contract still tells
agents to use the removed Workflows engine, the OpenSpec task-lane guidance still starts
`workflows` reviews, the repository-local `openspec/config.yaml` carries a second Explore policy,
and Backlog automation reads services that no longer exist. At the same time, the engineering
practices that made changes reviewable now exist only in archived change reviews and prompts.

The owner wants OpenSpec itself to be the single flow: its plugin-owned guidance must turn a change
into concrete tasks with model spec review before human review, a review of every lane, a full
conformance check, an integration review, a GIF demonstration and a PR. A very small always-on
fallback remains only for work done without OpenSpec.

## What Changes

- Keep the managed official OpenSpec CLI runtime and Explore context manager from main, and restore
  plugin-delivered workflow skills: materialize the six official skills from the selected managed
  CLI into the plugin's private cache, refresh them when the runtime updates, serve them as
  on-demand catalog entries, and append the single plugin-owned delivery guidance to
  `openspec-propose`, `openspec-update-change` and `openspec-apply-change`. Keep Explore context
  guidance separate, keep project config limited to repository facts, and keep normal user/project
  skill precedence.
- Add the model spec-review gate. `propose` authors the complete plan, then an independent reviewer
  in a separate session checks it until PASS; only then does the plan reach the user. `update`
  invalidates a stale PASS, and `apply` refuses to start without a current one.
- Make every implementation lane (`## N.` in `tasks.md`) end with a tracked lane-review task that
  covers every implementation task in that lane and requires an independent reviewer's PASS before
  integration. Per-task review is no longer mandatory; a one-task lane is reviewed as that task.
- Add the final conformance and integration gates. Every delta requirement and scenario, proposal
  goal, and design decision gets code and test/check evidence. Any conformance gap blocks PASS.
  Integration review runs on the combined tree after all lane reviews, fixes and the full gate, and
  blocks PR creation until PASS.
- Add explicit final tasks for a sanitized GIF of visible behavior and for opening the PR with the
  GIF, review records and verification evidence. Before opening or updating the PR, refresh the
  working branch from the current target branch, resolve conflicts, rerun required checks when code
  or the base changed, and verify the PR has no merge conflicts; every future change's `tasks.md`
  final serial group includes that branch-refresh and mergeability task. Keep the worktree until
  review; merge, sync and archive stay separate.
- Put TDD, worktree isolation, lane rules and executable task shape into the delivery guidance.
  Scope and consent questions move into Explore and Propose; the fallback retains only one short
  guard against scope expansion.
- **BREAKING**: slim `@dsh-studio/plugin-working-principles` to a short fallback contract and the
  on-demand `verify-change` skill. Remove its `working-principles`, `instruction-budget` and
  `interface-design` skills and the large always-on goal, checkpoint, delegation, review-dispatch
  and capacity policies. OpenSpec guidance is authoritative when an OpenSpec workflow is active.
- **BREAKING**: remove every live Workflows dependency and reference. Delete the OpenSpec panel's
  Workflows review services, review states, readiness percentage and review-gated archive checks;
  remove the repository-local Explore copy; and remove all active guidance, docs, tests and guards
  that name the removed engine. Historical archives remain unchanged.
- **BREAKING**: delete `@dsh-studio/plugin-backlog` and Backlog automation completely: package,
  skills, setup row and vendored copy, machine-local job surface, dedicated docs, tests, generated
  inventory entries, release and acceptance scripts.
- Add repository guards that fail on active Workflows identifiers, on a second copy of Explore or
  delivery policy in `openspec/config.yaml`, and on a reintroduced Backlog package or row.
- Remove the remaining runtime and specification consumers of the old engine: the dev-host review
  deferral, session-retro's Workflows review evidence, issue-triage's Workflows draft/intake paths,
  and Backlog's daily-release automation and Host jobs.

## Capabilities

### New Capabilities

- `openspec-delivery-flow`: The plugin-owned OpenSpec execution contract: single source, independent
  spec, lane and integration review, review records, conformance, TDD, worktree and lane rules,
  GIF and PR finalization, and source-of-truth guards.
- `working-contract-fallback`: The minimal always-on contract and retained `verify-change` skill
  used when no active workflow supplies its own execution guidance.

### Modified Capabilities

- `openspec-skills`: Materialize the six official workflow skills from the selected managed CLI and
  refresh them with runtime updates; replace the old registration ban with automatic skill delivery
  and the delivery-guidance addendum, preserve local precedence, and update the rulebook.
- `openspec-runtime` and `openspec-explore`: Keep managed runtime installation, PATH, recovery and
  Explore context synchronization, while allowing private skill-cache materialization and scoping
  Explore-only customization to the managed context.
- `session-guidance`: Replace the large working contract with the fallback contract, shrink the
  always-on change-delegation section to a pointer, update prompt budgets, and remove the
  superseded goal, interface-design, checkpoint, review-dispatch and focus requirements.
- `openspec-panel`: Remove review state, live review and review coverage from change rows; remove
  the whole-spec review requirement from archive; show plain task completion.
- `dev-loop`: Remove Host-rebuild deferral for live Workflows reviews; rebuilds apply in place.
- `issue-triage`: Move drafts out of the removed Workflows draft path and promote through the
  normal OpenSpec propose flow.
- `daily-release`: Remove the Backlog release job, Host tool, scheduler, recovery, monitor and
  activation requirements; keep the general release tooling contracts.
- `session-retro`: Remove Workflows review-record and portable-approval ingestion from its digest.

## Impact

- Changes `@dsh-studio/plugin-openspec`, `@dsh-studio/plugin-working-principles`, the setup bundle,
  repository validation, tests, README and active documentation.
- Deletes `@dsh-studio/plugin-backlog` and its setup, release, inventory, documentation and test
  surfaces; reusable release helper modules move into the repository scripts before deletion.
- Simplifies the dev host, issue-triage and session-retro integrations that
  currently consume Workflows data.
- Removes Workflows services and tests from the OpenSpec panel and from active guides; no new
  runtime engine, dependency or review service is introduced.
- Materializes the official skills from the selected managed CLI at runtime instead of vendoring
  upstream skill files, and leaves historical `openspec/changes/archive/**` and release-note
  records untouched.
