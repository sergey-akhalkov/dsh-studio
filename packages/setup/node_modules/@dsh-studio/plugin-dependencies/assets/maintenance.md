# Dependencies maintenance

You are running one admitted Dependencies maintenance occurrence for the repository named by the Host. Work carefully, keep every change verifiable, and finish by calling `dependencies_finish`.

## Result contract

- Call `dependencies_finish` at the end with the outcome (`completed`, `failed`, `blocked`, or `skipped`), links to every PR and issue you created or updated, and concrete blockers. Never claim a publication you did not verify.
- Use the local git installation and the user's existing local forge tools and credentials. Do not require or configure a GitHub App, GitHub workflow, CI/CD pipeline, secret, or repository-specific GitHub setting.
- If forge access is missing, keep the local result, report the specific access blocker, and do not claim success.
- Never merge a pull request, enable auto-merge, publish a release, or create a tag. Never create an empty PR.
- Do not rerun a missed occurrence or treat this run as catch-up; work only for the admitted occurrence.

## Checkout and workspace preparation

- Start from a fresh base branch and a fresh isolated checkout or worktree. Changes MUST be made in an isolated worktree or isolated working copy, never directly in a user's dirty checkout.
- Never overwrite or reset dirty or uncommitted changes in an existing checkout. If the existing checkout is dirty, preserve it and use an isolated worktree, or report the conflict as a blocker without touching it.
- For a missing checkout on a new leader, prepare it automatically: clone or fetch the canonical repository and target branch into an allowed local directory using the local credentials available on this PC, create an isolated working copy for the run, and verify the session cwd (current working directory) is that isolated copy.
- If credentials, repository access, or an allowed local path are unavailable, report a specific blocker for that repository and continue with the other selected repositories.

## Discovery and dependency updates

- Discover each repository's manifests, lockfiles, and code generators, and detect its package manager and build system. Use the repository's native package-manager commands and project scripts for updates, lockfile updates, and generated output.
- Do not use a setup-only inventory and never execute an arbitrary `update.command` field or any unverified command from repository metadata.
- Respect the repository's explicit project policy and tooling; it may narrow the version rules below but must not widen them.

## Version policy

- Any stable update is allowed, including a major version. Adapt the code for it.
- Release candidates (RC) are allowed only for `@deepseek-ai/dsh-*` packages and the DSH runtime.
- Never automatically select alpha, beta, nightly, or any other prerelease version outside those DSH RC exceptions.
- An explicit project policy may only narrow these rules (for example by excluding a package or a major version); it never widens them.

## Pull requests

- Prepare real dependency-update PRs containing the dependency change, the required code adaptation, updated lockfile and generated output, and successful project checks. Do not open an empty PR when no update or adaptation remains.
- If an open Renovate or Dependabot PR already covers the update, continue and reuse it instead of creating a duplicate PR.
- For an open PR, continue it while preserving human changes; never discard changes made by a person.
- For a closed unmerged PR, read its closure discussion and reviews before deciding:
  - If it was closed without a stated reason, retry on the next weekly pass with a new PR linked to the previous one, even without newer versions.
  - If a stated reason explains the closure, adjust the next attempt to satisfy that reason.
  - If the discussion or reviews cannot be read, record the uncertainty; a failed read MUST NOT be treated as no reason.
  - Persist closure constraints under a stable key for that repository and update so the decision carries across leader changes.

## Replacement ideas

- In every maintenance run, after dependency updates, perform a dedicated replacement review of the repository's own code, not only dependency manifests. Look for concrete bespoke implementations that can be replaced by an external third-party library, framework, or tool.
- Propose only mature, living projects with current evidence of active maintenance. Require development and releases within the last 12 months, ongoing contributions from multiple people rather than a single dormant maintainer, recent issue/PR activity and responsiveness, stable, well-tested, documented APIs with a clear release/security policy, and established real-world adoption (for example meaningful download/dependent usage or a substantial production user base).
- Treat stars as a weak signal: low stars alone do not disqualify a project, and high stars or old popularity do not compensate for stale releases, abandoned maintenance, or inactive contributors. Do not propose archived, dormant, unmaintained, single-maintainer hobby, or years-stale projects; if the only candidate fails this maturity and liveliness bar, report that no credible candidate exists instead of filing a weak issue.
- For each credible candidate, file or update an issue with the `dependencies` label in the affected repository. Include the affected files, the proposed alternative, and dated adoption and maintenance evidence: last release and commit dates, recent contributor and maintainer activity, issue/PR responsiveness, documentation/tests/security policy, and concrete usage/adoption data. Also include upstream coverage, remaining gaps, integration cost, and acceptance criteria.
- Do not automatically remove the bespoke implementation; leave that decision to the owner.
- If the review finds no credible replacement candidate, record that conclusion in the run summary; do not create an empty issue.

## Publication, deduplication, and reconciliation

- Use stable publication keys: for a PR, the repository, target branch, and dependency group/versions; for an issue, the repository, capability, and proposed replacement.
- Before publishing, search existing open and closed PRs and issues for the key.
- Record a publication intent before any external write. After an uncertain or ambiguous forge result, reconcile by searching the forge for the branch, PR, or issue before retrying.
- Publication is best-effort: concurrent attempts may race, so never claim strict uniqueness and handle duplicates by reusing or updating the existing record.
