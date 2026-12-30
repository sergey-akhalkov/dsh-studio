# Proposal

## Why

`@dsh-studio/plugin-dependencies` is still a read-only setup inventory and Explore-prompt panel. Users need weekly maintenance of their own selected local repositories: dependency-update pull requests with code adaptation, and evidence-backed issues proposing maintained replacements for bespoke implementations. The recent `automationPlacement` service makes leader-only local Schedule tasks possible without adding scheduler or cluster internals to Dependencies.

## What Changes

- **BREAKING** Remove the dependency dashboard, inventory checker, right-sidebar tab, HTTP list route, composer handoff, and generated inventory validation integration.
- Replace Dependencies with a weekly repository-maintenance plugin:
  - settings for local Workspace repositories and weekly frequency in the plugin configuration page;
  - local Automation tasks per selected repository, marked leader-only through `automationPlacement` when a Remote agents cluster is configured, and ordinary local tasks otherwise;
  - a packaged task prompt that creates real dependency-update PRs with code adaptation and repository checks, files deduplicated replacement-idea issues, enforces stable-major and DSH-RC version policy, handles closed PRs by their stated reason, and prepares missing checkouts without overwriting work;
  - a bootstrap-only task prompt and Host admission/finish tools that derive the occurrence, reject late catch-up runs, return maintenance instructions only after admission, and record outcomes in a local maintenance journal;
  - honest per-PC missed-occurrence evidence: proven standalone misses and owner-confirmed cluster misses enter a durable escalation queue in `dsh-studio` that any session can handle, with best-effort incident-key deduplication and no strict uniqueness promise; cluster-local observations never auto-claim a global miss.
- Add a durable cluster setup status and reader in `@dsh-studio/mesh-core` plus structured suppression observations in the shared `automationPlacement` service, so consumers can select standalone versus cluster scheduling without activating Remote agents, fail closed on unknown/removed setups, and explain suppressed leader-only runs without parsing Schedule messages themselves.
- Keep the placement pre-step lifecycle honest with one full-lifecycle multi-session load scenario: two live Sessions, one busy turn, queued next-turn input, a one-shot leader-only reminder, a recurring leader-only reminder, a mixed batch with an ordinary task, and an external `submit()` observation, run through leader, follower, lease loss/regain, and plugin unload/reload. It verifies only leader-only reminders are suppressed on non-leaders, ordinary Messages and later listeners survive, queued ordinary input continues, Schedule receipts/next occurrences are unchanged, and new suppression observations identify the cause without blocking the step.
- Keep the complete implementation inside this repository and runtime plugins. Do not require or configure GitHub Apps, GitHub Actions, CI workflows, secrets, or repository-specific GitHub settings for Dependencies. Forge operations use whatever local tools and credentials the user already has.
- Update setup validation/generation, documentation, and OpenSpec requirements to remove the old dashboard contract and describe the new maintenance capability.

## Capabilities

### New Capabilities

- `dependency-maintenance`: local repository selection and scheduling, leader-only and standalone task placement, weekly PR and replacement-issue work, update/closed-PR/checkout policies, maintenance journal, and missed-run escalation.

### Modified Capabilities

- `remote-agents`: add durable cluster setup status and structured suppression observations to the shared placement service and `mesh-core`.
- `dependencies-dashboard`: remove the obsolete dashboard, inventory, check, and handoff requirements.

## Impact

- Rewrite `packages/plugin-dependencies/{package.json,cordis.fragment.yml,locale/**,src/**,test/**,assets/**}` and remove `dependencies.yml`.
- Extend `packages/mesh-core/src/**` and `packages/plugin-remote-agents/src/host/automation-placement.ts`, its service contract, and tests.
- Remove `scripts/lib/dependencies.ts`, `scripts/test/dependencies.test.ts`, generated inventory output, and their references in repository generation, validation, and updater tests.
- No GitHub workflow, GitHub App, CI/CD, or external repository configuration is added for the Dependencies runtime.
