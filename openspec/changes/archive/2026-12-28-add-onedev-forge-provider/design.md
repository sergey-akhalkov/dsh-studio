# Design

## Provider ownership

The OneDev provider lives in `@dsh-studio/plugin-onedev-cli` rather than a new package. It needs the
same native `serverUrl`, `trustCertsFile`, and DSH credentials record as the CLI tools, and keeping
them in one bundle avoids two competing OneDev connection settings. The host injects the optional
`forge` service only when the forge bundle is mounted and registers a provider whose family is
`onedev`, label is `OneDev`, change-request noun is `pull-request`, and host list is the saved server
origin's lowercase host (including a custom port). A `loader/volatile-update` listener replaces the
registration when the saved origin changes.

The provider reads credentials on every operation through the plugin's existing credentials
resolver. It therefore observes token rotation without re-registration and fails closed with an
`unauthenticated` result when the token is missing. The server URL must come from the plugin's
native settings; a value that exists only in the CLI fallback file cannot provide the token to the
host HTTP client. Invalid URLs, unreadable trust-certs files, missing tokens, and OneDev HTTP
errors become sanitized `ForgeFailure` values; the token never appears in URLs, logs, or errors.

## OneDev API mapping

The provider uses OneDev's compact `tod`-helper JSON endpoints for status and queries, standard
repository REST for file text, and the patch endpoints for unified diffs:

- `GET /~api/tod/get-pull-request?reference=<project>#<number>` supplies the status text, title,
  branches, head commit, reviewers, current build summaries, merge strategy, conflict flag, and
  merge-plan token when the server returns one.
- `GET /~api/tod/query-pull-requests` with the source-branch query and same-project filtering
  implements head-branch lookup; the project's default branch is excluded through `get-project`.
- `GET /~api/tod/get-pull-request-diff` is preferred for diffs. If a server answers 404, the
  provider reads `/tod/get-pull-request-patch-info` and fetches the authenticated
  `/~downloads/projects/<id>/patch` URL with the returned old and new commits. Both paths are
  required because the installed OneDev server exposes the older patch-info route. Statistics are
  computed from patch hunks, capped at one megabyte, and cached per pull-request head; a larger or
  failed patch read reports zero changed lines without failing the snapshot.
- `GET /~api/tod/get-login-name` verifies readiness. `GET /~api/repositories/<id>/files` decodes
  file text for the changes view. Canonical pull-request and file URLs are built from the saved
  origin and project path.
- `POST /~api/tod/merge-pull-request` merges after reading the pull request and confirming its head
  still equals the requested head; the merge-plan token is included when supplied. A moved head is
  `stale`, and a lost response after dispatch is `unknown`, never retried.
- Draft readiness uses the pull-request id found by number, then
  `POST /~api/pulls/<id>/work-in-progress` with `false`.

The status provider exposes batched snapshot and brief reads. Brief reads reuse the same compact
endpoint without fetching patch statistics. Snapshot mapping uses OneDev's merge strategy as the
single offered method, maps build statuses to pending/success/failure/cancelled checks, maps review
statuses to reviewer requests and verdicts, and leaves unavailable optional capabilities absent:
review threads, discussion activity, viewer lists, auto-merge control, branch updates, check
reruns, reviewer search, and merge-method choice.

## Session binding

The native forge-session projection already discovers pull requests from `git push` results and
from the panel's current branch. The OneDev provider implements `findByHead`, so both paths work
without host-specific client code. In addition:

- `tod_run` reports successful pull-request command output to `ctx.forgeSession.track`, which binds
  pull requests created by the model's preferred CLI tool even though that tool is not a shell.
- A `tod` command rule is registered with `forgeSession` so direct shell invocations (`tod pr
  create`, `tod pr get`, and related subcommands) bind by printed `link` fields or explicit
  pull-request URLs. The rule never invents a qualifier for a bare number without a server origin.

Binding observation is best-effort and runs after the command has already settled, so a missing
provider or forge session cannot change a tool result. The panel remains the fallback for commands
that print no URL.

## Compatibility and limits

OneDev servers that predate the newer diff endpoint still work through the patch-info/download
fallback; merge tokens are optional so older servers without `mergePlanToken` also work. OneDev's
compact detail payload omits review threads, activity, and some merge-permission data, so those
optional capabilities are not advertised rather than guessed. Patch statistics over one megabyte
are intentionally reported as zero. The provider uses only external REST calls and never mutates a
pull request while polling.
