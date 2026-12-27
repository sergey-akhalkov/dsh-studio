# Spec Delta

## ADDED Requirements

### Requirement: OneDev pull-request forge provider

When the optional DSH forge service is mounted and native `serverUrl` is set, the plugin SHALL
register one `onedev` provider for that lowercase host (including port), and replace or withdraw it
on origin or lifetime changes. It MUST map OneDev remotes and canonical pull-request URLs, verify
readiness through `get-login-name`, and report missing or rejected credentials as sanitized
`unauthenticated`.

#### Scenario: Configured server registers

- **WHEN** the forge bundle is active and the plugin's native settings contain a valid http(s)
  server URL
- **THEN** the provider is registered for that host and reports `ready` after a successful
  authenticated `get-login-name` check

#### Scenario: Missing or rejected token

- **WHEN** no token is stored in the DSH credentials record or plugin settings, or OneDev answers
  401/403
- **THEN** readiness reports `unauthenticated` and pull-request reads fail with the same sanitized
  classification

#### Scenario: Server URL changes

- **WHEN** the saved plugin server origin changes while forge is running
- **THEN** the provider is replaced for the new host without leaving the old host served

#### Scenario: URL and remote mapping

- **WHEN** a OneDev remote or pull-request page URL for the configured host is supplied
- **THEN** it maps to the OneDev repository and pull-request reference, and the canonical URL is
  `https://<host>/<project>/~pulls/<number>`

### Requirement: OneDev pull-request status and checks

The provider SHALL map OneDev pull requests into DSH snapshots and briefs: state, draft, branches,
conflicts, reviewers, current builds, changed lines, merge eligibility, and the pull-request merge
strategy. Brief polls MUST skip statistics. Statistics MUST be cached per head, counted from hunks,
and treated as zero when over 1 MiB or unreadable. Older servers MUST work through patch-info and
authenticated patch download.

#### Scenario: Status snapshot

- **WHEN** a watched OneDev pull request is polled
- **THEN** the snapshot carries its current state, branches, reviewers, conflicts, build checks
  with states, changed-line counts, merge method, and merge readiness

#### Scenario: Brief poll

- **WHEN** only brief watchers remain
- **THEN** the provider returns title, state, draft, mergeability, review decision, and check rollup
  without requesting patch statistics

#### Scenario: Patch fallback

- **WHEN** the diff endpoint answers 404
- **THEN** the provider reads patch info and downloads the patch with the returned project and
  commit range

#### Scenario: Oversized diff

- **WHEN** a pull-request patch exceeds the statistics cap
- **THEN** the status still succeeds with zero changed lines instead of failing polling

### Requirement: OneDev pull-request actions and code reads

The provider SHALL read diffs only at the requested head, read file text, build file URLs, merge
only at the confirmed head with the available merge-plan token, and mark a draft ready. A moved
head MUST return `stale`; an unconfirmed sent merge MUST return `unknown` and never retry.
Unsupported optional capabilities MUST remain absent.

#### Scenario: Stale diff or merge

- **WHEN** the pull-request head moved after the user saw it
- **THEN** a diff read or merge reports `stale` without returning another head's patch or merging

#### Scenario: Confirmed merge

- **WHEN** the head still matches and OneDev accepts the merge request
- **THEN** the merge reports success and the next poll refreshes status

#### Scenario: Draft ready

- **WHEN** the user marks an open draft ready
- **THEN** the provider resolves the pull-request id by number and sends work-in-progress `false`

#### Scenario: File read

- **WHEN** the changes view requests a file at a full commit hash
- **THEN** the provider returns its decoded text or a classified failure for oversized, missing, or
  inaccessible files

### Requirement: OneDev pull-request Session binding

The plugin SHALL bind OneDev pull requests to a Session from successful `tod_run` pull-request
output, direct `tod` shell commands, `git push` branch discovery, and panel branch discovery. The
command rule MUST select explicit pull-request URLs and qualified references only with a literal
server origin, and MUST NOT bind links from descriptions.

#### Scenario: `tod_run` creates or reads a pull request

- **WHEN** a successful `tod_run` call for `pr create` or a pull-request read reports a OneDev
  pull-request link
- **THEN** that link is recorded as a Session binding and the native row indicator and panel can
  show its status

#### Scenario: Branch discovery

- **WHEN** the Session pushes a branch or reports it to the panel and OneDev has open same-project
  pull requests for that branch
- **THEN** `findByHead` returns those references and excludes the default branch and forks

#### Scenario: Direct `tod` shell reference

- **WHEN** a shell `tod pr get` or similar command prints its own `link` field
- **THEN** the forge-session rule binds that pull request; links in the description alone do not
  bind another pull request

#### Scenario: Unsupported capabilities

- **WHEN** the native UI asks for review threads, discussion activity, viewer lists, auto-merge,
  branch updates, check reruns, or reviewer search
- **THEN** the OneDev provider advertises no such capability and existing optional-surface behavior
  remains in effect
