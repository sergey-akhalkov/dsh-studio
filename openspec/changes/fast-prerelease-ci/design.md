# Design

## Context

See `proposal.md` for the motivation and the delta specs for required behavior. The design is based on fresh `origin/main` at `f8f79100a868a8feb08aff2ca7f7b4da1f5df8be`.

Today one workflow runs `versions -> validate -> gate -> publish -> release -> close-issues`. `gate` has an unconditional `needs: validate`, and `validate` is the only job that resolves the DSH matrix and runs every product check. `versions` installs dependencies, classifies only the alpha test exception, and always resolves the DSH matrix. On the `11.1.0-rc.9` run, total duration was 4m44s and `validate` alone took 1m54s. The release commit changed only version manifests and the lockfile.

The current affected-module selector ignores version-only manifest and lockfile changes and runs no Vitest when the selection is empty. The stable promotion commit therefore commonly runs no unit tests, and its composition and installer steps remain conditional on affected outputs. The change has no UI or installer-runtime surface.

## Goals / Non-Goals

**Goals:**

- Make the route decision before the DSH lookup and before any validation work.
- Skip the complete validation job for alpha and RC release commits while preserving release publication.
- Make stable release validation complete: the whole configured Vitest suite and both installation exercises, independent of changed paths.
- Keep publication ordering, stable-only closeout, release recovery, and Hindsight behavior unchanged.

**Non-Goals:**

- Local `release:prepare` gates, post-release dogfood, installer resolution, prerelease recovery, or a fast-route installation smoke test.
- Combining release jobs, changing runners, reducing dependency install time, or redesigning the market generator.
- Removing Hindsight acceptance from RC. The owner explicitly chose to retain it.

## Decisions

### One workflow with a pre-validation route

Keep `release.yml` as the sole CI and release workflow. Replacing the `versions` job with a `prepare` job makes the route boundary explicit: checkout, install dependencies, classify the commit, and resolve the DSH matrix only when validation will run. A separate workflow would duplicate SHA selection, recovery, publication ordering, and concurrency control for little gain. Putting conditions only on the test step was rejected because it would leave the Windows job, DSH CLI install, build, drift, type-check, lint, and repository checks in the fast path.

### A three-value validation mode

Replace the alpha-only `skip_tests` output with `validation_mode`:

| Mode | Selected when | `validate` behavior |
|---|---|---|
| `skip` | Push to `main` changes the shared version from its parent to strict alpha or RC | Job skipped entirely |
| `full` | Push to `main` changes the shared version to stable; verified stable recovery dispatch | Full stable validation |
| `affected` | Pull request, other or unchanged-version push, plain manual dispatch, legacy or other prerelease | Existing affected-module validation |

Only a main-branch push with a version transition to strict alpha or RC selects `skip`. A version string in a pull request or an ordinary push never selects it. An inspected candidate that cannot be read fails the classifier and the run; it does not fall back to `skip`.

The shipped-version comparison, commit checks, and strict channel classifier already exist in `scripts/release-test-policy.ts` and `scripts/lib/release-channel.ts`. Rename the policy module to `release-ci-policy.ts` because it now controls the whole validation job. Recovery dispatch keeps its existing stable-only support: a stable recovery selects `full`; a prerelease recovery is not introduced and still fails the existing recovery gate.

### Skip the whole validation job without breaking the gate

`validate` depends on `prepare` and has `if: needs.prepare.outputs.validation_mode != 'skip'`. The DSH matrix is resolved only for non-skip modes; a skipped route does not need the registry lookup.

`gate` then needs both `prepare` and `validate`. Its release-event condition remains limited to main pushes and recovery dispatches, but it must use `always()` and `!cancelled()` so a skipped dependency does not skip the gate. Publication is permitted only when `needs.prepare.result == 'success'` and one of two exact states holds:

- `validation_mode == 'skip'` and `validate.result == 'skipped'`;
- `validation_mode` is exactly `full` or `affected` and `validate.result == 'success'`.

Any failed or cancelled prepare, empty or unknown mode, and failed, cancelled, or unexpected validation result prevents the gate from running. This avoids turning a failed stable check into permission to publish. Existing `gate` outputs, `publish`, `release`, and stable-only `close-issues` remain unchanged.

### Preserve Hindsight on the fast route

The gate still runs `check-hindsight-acceptance.ts` before classifying the release commit, and the generator still calls the same policy. Alpha can publish with a blocked report; RC requires a pass or the existing owner-requested interim form; stable requires a pass. Removing either check would be required to bypass blocked RC, and the owner chose not to do that. No Hindsight or market-generator code changes.

### Stable validation ignores affected selection

For `validation_mode == 'full'`, split the unit-test execution into explicit steps:

- `pnpm test` runs the entire configured Vitest suite.
- Composition and installer validation run unconditionally, in addition to the existing unconditional build, drift, generation, type-check, lint, and repository checks.

The affected-module detection step and affected-test step run only for `affected`. Composition and installer conditions become `full` or the existing affected `setup`/`full` flags. The existing `affected-tests.ts --all` option is not needed; `pnpm test` is the repository's canonical whole-suite command, and its update pre-hook already no-ops in CI. Stable recovery uses the same `full` route.

### Stable runtime and compatibility remain stable-only gates

The fast route publishes committed packages; it cannot rebuild or repair the release commit. The market still validates its format and immutable commit pins, and the installer still enforces `engines.dsh`. Stable validation remains the point that reproduces committed runtime and exercises composition and installation on the newest compatible DSH. Alpha and RC trade those CI checks for speed, which the requirements state explicitly rather than implying that validation still runs.

## Risks / Trade-offs

- **A prerelease can reach the market with stale committed runtime or an untested DSH composition.** Local `release:prepare` still runs its existing gates before the commit is pushed, and stable still runs the full gate before promotion. The fast route does not add protection against a bypassed or environment-specific local check.
- **Stable releases take longer.** Full Vitest and unconditional installation exercises are intentionally more expensive than affected selection. This is the requested trade-off for stable confidence.
- **Gate dependency errors could block all publication or let stable bypass validation.** Workflow tests must assert both permitted states and reject every other combination, including failed and cancelled validation.
- **Route spoofing or accidental skips.** Only main pushes with a real version transition to strict alpha or RC qualify; PRs, unchanged versions, invalid channels, and unreadable commits do not. Policy tests cover each case.
- **RC can still wait or fail on Hindsight acceptance.** This is retained by explicit owner decision and is not a regression from the fast route.
- **The prepare job still installs dependencies and runs on Ubuntu.** Further latency reduction by merging classification with the gate or changing the publish runner is deferred; it does not change the required behavior.

## Migration Plan

No data or package migration is required. Implement the policy and workflow change, update the workflow and policy tests, update the delta specs and `AGENTS.md`, then run the narrow tests, the repository/static checks required for the implementation, and the normal release verification. Accepted `openspec/specs/` are synchronized from the delta specs during archive after merge and release. Rollback is a revert of the workflow, policy, tests, and guidance; existing tags, releases, and market history are untouched.
