# Proposal

## Why

`@dsh-studio/plugin-dependencies` is still a read-only setup inventory and Explore-prompt panel. Users need weekly maintenance of their own selected local repositories: dependency-update pull requests with code adaptation, and evidence-backed issues proposing maintained replacements for bespoke implementations. The recent `automationPlacement` service makes leader-only local Schedule tasks possible without adding scheduler or cluster internals to Dependencies.

## What Changes

- **BREAKING** Remove the dependency dashboard, inventory checker, right-sidebar tab, HTTP list route, composer handoff, and generated inventory validation integration.
- Replace Dependencies with a weekly repository-maintenance plugin:
  - settings for local Workspace repositories and weekly frequency in the plugin configuration page;
  - local Automation tasks per selected repository, marked leader-only through `automationPlacement` when a Remote agents cluster is configured, and ordinary local tasks otherwise;
  - a packaged task prompt that creates real dependency-update PRs with code adaptation and repository checks, files deduplicated replacement-idea issues, enforces stable-major and DSH-RC version policy, handles closed PRs by their stated reason, and prepares missing checkouts without overwriting work;
  - a local maintenance journal that rejects late catch-up runs, records skipped occurrences and their causes, and queues deduplicated operational bug reports in `dsh-studio`.
- Extend the shared `automationPlacement` service with a cluster-configured query and structured suppression observations so consumers can select standalone versus cluster scheduling and explain missed leader-only runs without parsing Schedule messages themselves.
- Keep the complete implementation inside this repository and runtime plugins. Do not require or configure GitHub Apps, GitHub Actions, CI workflows, secrets, or repository-specific GitHub settings for Dependencies. Forge operations use whatever local tools and credentials the user already has.
- Update setup validation/generation, documentation, and OpenSpec requirements to remove the old dashboard contract and describe the new maintenance capability.

## Capabilities

### New Capabilities

- `dependency-maintenance`: local repository selection and scheduling, leader-only and standalone task placement, weekly PR and replacement-issue work, update/closed-PR/checkout policies, maintenance journal, and missed-run escalation.

### Modified Capabilities

- `remote-agents`: add placement capability status and structured suppression observations to the shared placement service.
- `dependencies-dashboard`: remove the obsolete dashboard, inventory, check, and handoff requirements.

## Impact

- Rewrite `packages/plugin-dependencies/{package.json,cordis.fragment.yml,locale/**,src/**,test/**,assets/**}` and remove `dependencies.yml`.
- Extend `packages/plugin-remote-agents/src/host/automation-placement.ts`, its service contract, and tests.
- Remove `scripts/lib/dependencies.ts`, `scripts/test/dependencies.test.ts`, generated inventory output, and their references in repository generation, validation, and updater tests.
- No GitHub workflow, GitHub App, CI/CD, or external repository configuration is added for the Dependencies runtime.
