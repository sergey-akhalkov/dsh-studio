---
name: backlog
description: >
  Backlog automation: run the configured nightly jobs through one machine-local registry and the
  GitHub App identity. Use for the backlog bootstrap, sync, preflight, dedicated checkout, claims,
  checkout lock, owner board, and issue publication; the jobs themselves are separate skills.
---

# Backlog automation

The automation turns the owner's issues into reviewable OpenSpec change pull requests and then into
implementation pull requests, all authored by one GitHub App and merged only after the owner's
standard GitHub review. This skill owns the shared machinery; each job has its own skill.

**The registry is machine-local.** The owner edits `<main checkout>/.dsh/backlog.json`; the bootstrap
and sync copy it into the automation checkout, where every job reads the same values. Never commit it:
`.dsh/` is git-ignored. Configuration is read at each invocation; a running job keeps the values it
started with.

## Tools

| Tool                | What it does                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `backlog_config`    | Print the resolved registry: defaults merged with `.dsh/backlog.json`.                        |
| `backlog_admin`     | `checkout`, `preflight`, `bootstrap`, or `sync`. Bootstrap creates the checkout and tasks.     |
| `backlog_claim`     | `create`, `release`, or `read` the Create Reference claim for one change.                      |
| `backlog_lock`      | `acquire` or `release` the one checkout lock over HEAD and index work.                         |
| `backlog_board`     | Read-only owner board: both pull requests, state, and the next owner action per change.        |
| `backlog_proposal`  | `select`, `prepare`, or `open` the proposal job's change and pull request.                     |
| `backlog_publish`   | Sanitize and publish one finding as an app-authored issue, or comment on the canonical one.   |
| `backlog_issue`     | `complete-explore` from the bound issue session: publish the sanitized report, verify it, then replace `openspec-explore` with `openspec-explore-done`. |
| `performance_evidence` | Read-only bounded evidence bundle for one derived performance observation window.          |
| `performance_window` | `claim`, `freeze`, `complete`, `recover`, or `read` the private performance window journal.  |
| `tokenomics_evidence` | Read-only bounded cost evidence bundle for one tokenomics observation window.                |
| `tokenomics_window` | `claim`, `freeze`, `complete`, `recover`, or `read` the private tokenomics window journal.   |

The job skills are `backlog-proposal`, `backlog-exploratory`, `backlog-refactoring`,
`backlog-performance-tuning`, `backlog-tokenomics`, and `backlog-retro`; the implementation and
monitor jobs ship their own skills.

## Activation

1. Install the GitHub App with contents, issues, and pull-request write, plus metadata and checks
   read. Store the app id, installation id, and private key PEM in the profile secret named by
   `app.privateKeySecret` (a credentials record `{ kind: "grant", payload: { "privateKey": "<PEM>" } }`).
   The key never enters a checkout.
2. Enable the row (`disabled: false` on `dsh-studio-backlog`) and restart the session.
3. Run `backlog_admin` with `action: "bootstrap"` from the main checkout. It clones the dedicated
   automation checkout, runs the preflight against it, creates one task per enabled job and exactly
   one monitor task, and leaves the main checkout untouched.
4. After a cadence, cap, checkout, or enablement edit, run `action: "sync"`. It updates an existing
   task in place and deletes the task of a disabled job; it never creates a second task.

The setup creates no task at install. A task title is `Backlog: <job id>`; the sync relies on it.

The `performance-tuning` discovery job ships disabled by default with the daily 03:00 UTC rule
(`DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY`) and cap 1. Enabling it requires the
`performance-optimization` label, the `backlog-performance-tuning` skill, the installed
`openspec-explore` skill, and the `performance_evidence`, `performance_window`, and
`backlog_publish` tools. Bootstrap creates exactly one `Backlog: performance-tuning` task with
`target: new` in the automation checkout and the private main-project context; repeated bootstrap is
idempotent, and sync updates or removes only its owned task. The approval label must not equal
`performance-optimization` case-insensitively: the publisher drops a draft label that equals the
approval label, so an enabled job stops with the configuration as the remedy instead of publishing
without its required label.

The bound main checkout is only the read-only measurement source; the window and discarded-cursor
journal `.dsh/backlog/performance/` and the shared publisher record
`.dsh/backlog/publications/performance-tuning.json` both live in the automation checkout. Ranking
selects one owner mode (`confirmed`, `estimated`, or `insufficient`) across the material contenders.
Initial calibration is 1 current observation, 3 independent direct samples within seven days, 10 per
side for comparative claims, 20 per side for statistical claims, 80% coverage, at most 25% relative
uncertainty, and `Q`/`A` of at least 2 for an optimization publication. Sources without evidence
stay explicitly unknown and unavailable build, test, CI, or interaction evidence is never a zero.
Claiming an unfinished window resumes it: `claimed` continues with its owner attempt, `pending`
replays the same frozen intent and stored body/labels from private state without reformatting, and
`published`/`quiet` are terminal; a pre-write sanitizer refusal moves `pending` to terminal
`rejected`, keeps the selection/reason, and advances the cursor so the next window proceeds. `recover`
applies only to missed periods on the active grid when no claimed or pending window exists; completed
windows before a changed `DTSTART` remain valid history. The performance job accepts `FREQ=DAILY` with
optional positive `INTERVAL` from a UTC `DTSTART:...Z`; one shared parser refuses non-UTC DTSTART,
duplicate/unsupported RRULE parameters before registry copy or schedule sync and keeps the old config.
A live attempt is owned by its claiming session even when two sessions share a run id; expired leases
hand off while retaining every research session. Reconciliation checks body-text criteria, full
coverage before any partial remainder regardless of order, and treats a noncanonical app-authored
equivalent issue as private coverage rather than a comment target. The required label is the exact lower-case `performance-optimization`: preflight rejects case
variants with a rename, refuses case-insensitive conflicts with `labels.approval`, `labels.explore`,
`labels.propose`, or `labels.apply`, and the publisher refuses drafts carrying owner labels before any
token call. To stop safely, disable the job and run `sync`: its task is removed while existing issues,
publication records, and window history are preserved.

The `tokenomics` discovery job also ships **disabled by default** with skill `backlog-tokenomics`,
the daily 04:00 UTC rule (`DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY`) and cap `1`. The
`dsh-studio-backlog` row stays disabled while issue #55 remains in force; the job is independent of
`performance-tuning`, and either job remains available when the other is disabled. Enabling
`tokenomics` requires the owner-provisioned exact lower-case `tokenomics` label, the
`backlog-tokenomics` and `openspec-explore` skills, the `tokenomics_evidence`, `tokenomics_window`,
and `backlog_publish` tools, and the observability evidence service. The approval and other owner
labels must not equal `tokenomics` case-insensitively; preflight stops with the registry
configuration as the remedy, and the automation never creates the label automatically or
substitutes the generic automation label. Missing `.dsh/tokenomics.json` is permitted and leaves
resource analysis available. Bootstrap creates exactly one `Backlog: tokenomics` task with a
fresh-session target in the automation checkout and the bound main-project context; repeated
bootstrap is idempotent and sync updates or removes only its owned task while preserving unrelated
schedules, persistent issue tasks, and publication records. Private state lives under
`.dsh/backlog/tokenomics/` and `.dsh/backlog/publications/tokenomics.json` in the automation
checkout, never in the main checkout. One finding is permitted per fixed UTC observation window,
independently of a cap above one; a published, quiet, or withheld window is terminal. An uncertain
GitHub result stays `pending` and replays the same frozen intent; a definitive pre-send sanitizer
or commercial disclosure refusal becomes `withheld` and frees only the next daily occurrence.
Recovery resumes a claimed or pending occurrence, treats multiple unmatched missed recurrences as
ambiguous with a remedy, and never reconsiders a terminal occurrence. Overlapping general and detail
confirmed charges that reference the same expenses count once, and unprovable independence leaves
monetary effectiveness unknown without a fabricated total; comparative candidates are comparable by
measured population and basis rather than signal id. Existing-work reconciliation uses the latest
confirmed follow-up verdict for the identity before merged or implemented flags, keeping pending
observations unchanged and missed-target or regressed findings eligible; measurement requests apply the
same reconciliation eligibility while preserving actual ranks and returning quiet when none eligible.
Rollback is to disable the job and run sync, preserving historical issues, private window records,
unresolved publication intents, and owner-managed tariffs; package downgrade follows the setup
rollback procedure and never modifies provider billing.

## The registry

```json
{
  "tracker": "github",
  "repository": "owner/name",
  "checkout": "../name-automation",
  "app": { "appId": "123", "installationId": "456", "privateKeySecret": "dsh-studio-backlog/github-app" },
  "labels": {
    "approval": "approved for work",
    "automation": "automation",
    "exploratory": "exploratory testing",
    "refactoring": "refactoring",
    "priorityPrefix": "priority:"
  },
  "jobs": [{ "id": "proposal", "enabled": true, "rrule": "DTSTART:20260101T033000Z\nRRULE:FREQ=DAILY" }]
}
```

- `jobs` merges by `id` over the shipped defaults: a field present in the file wins; a new id is
  added; an id omitted from the file keeps its default. Disable a default job with
  `"enabled": false`.
- Every job has a `kind` (`proposal`, `discovery`, `implementation`, `dependency-update`, `monitor`,
  or `release`), a `skill`, an `enabled` flag, an rrule (one `DTSTART` line and one `RRULE` line), and
  a `cap`. Exactly one monitor entry is allowed.
- `app` is required for the preflight; `repository` defaults to `gh repo view`; `checkout` defaults to
  a sibling directory `<main>-automation`.
- `labels.approval` is the owner's selection gate. The automation never sets it.
- The nine OpenSpec labels are configured defaults: `openspec-explore`, `openspec-explore-done`,
  `openspec-propose`, `openspec-propose-done`, `openspec-change-proposal`, `openspec-apply-ready`,
  `openspec-apply`, `openspec-change-applying`, and `openspec-apply-done`. Only authenticated owner
  label events request a stage; status labels grant no authority. The preflight requires all nine
  plus the existing approval, automation, discovery, and priority labels.

## Issue sessions and the single archive approval

Each participating issue gets one persistent Harness task (`target: new_once`) and one unique
repository/issue/task/session binding in the automation checkout. The first delivery records the
session id before further deliveries; later stages and remarks are queued to that same session,
serialized per issue and parallel across issues. The optional public `sessionId` marker in the issue
description is maintained only by the Host marker operation (preserving owner text and unrelated
markers), is verified against local ownership before delivery, and never grants authority.

On `openspec-explore`, the monitor delivers the issue URL and owner event id to the bound issue
session. Run the `openspec-explore` method and, when the analysis is complete, call
`backlog_issue(action: "complete-explore", issue, event, body)` from that same bound session. The
Host sanitizes and publishes the report mentioning the owner, verifies the report marker, records
the completed stage, and only then replaces `openspec-explore` with `openspec-explore-done`.

The owner's approval of the presented implementation head H1 authorizes archiving H1 and merging
its verified archive-only successor H2 while that H1 approval remains valid. The monitor retains
the H1 presentation and accepted review identity, waits for green H2 checks, and merges the
verified archive-only H2 without requesting a second owner approval. It restores the active change
on a late remark, revoked approval, or base merge, reports incompatible branch protection without
bypass, and never lets an arbitrary successor inherit H1 approval. Release pull requests remain
owner-merged; removals stop for the owner's major decision.

## Writes, claims, and state

Every read and write uses the app's installation token minted for the run: `gh` runs with
`GH_TOKEN` set to it, and the REST calls carry `Authorization: Bearer <token>`. Never run an
automation write with the owner's `gh` credentials, and never print the private key or a token.

The state lives in the automation checkout's git-ignored `.dsh/backlog/`: one lease per job, the
checkout lock, batch journal, presentations, approvals, identities, claims, publication
fingerprints, and the performance window journal under `.dsh/backlog/performance/`. The main
checkout and its index stay untouched. A performance window record is keyed by the UTC scheduled
instant (for example `20261214T030000Z.json`) and moves `claimed -> pending (frozen) -> published`
or `claimed -> quiet`; an expired claim is reconciled before another attempt owns it, `pending`
stays replayable with the same frozen intent, and `complete(published)` requires a confirmed
publisher result. `recover` is the bound-caller-only action that marks missed recurrence periods as
`discarded` cursor marks without touching `published`, `quiet`, or `pending`, and publishes nothing.

Before changing HEAD or the index, acquire the checkout lock with `backlog_lock`. Check the branch
after acquisition; release it in a `finally`-equivalent path. Lane worktrees are independent and do
not take this lock.

A change claim is the full ref `refs/heads/automation/claim/<change>` created through the GitHub
Create Reference API. The run id and lease are recorded before the create, the 201 response is read
back, and an expired claim is released by deleting the ref. A second create fails; never replace a
live claim.

## Publication

`backlog_publish` is the only issue writer. It runs the sanitizer first: a draft containing a secret,
an absolute machine path, a session identifier, or a session quote is refused and reported privately
by rule; nothing is sent. A new finding creates one issue with the configured labels and a hidden
marker plus a stable fingerprint. A new unconfirmed occurrence adds one comment to the canonical
issue; a closed recurrence is reopened first for a new unconfirmed occurrence; a confirmed
occurrence and the replay of the same occurrence send nothing, and a lost-answer create reconciles
without a second comment. The per-job cap counts new issues per run. For `performance-tuning`,
`backlog_publish` requires a matching frozen intent from `performance_window` before any token or
GitHub call; a sanitizer rejection or uncertain result keeps the frozen selection and forbids
substituting another candidate. Never edit an issue body, delete an issue, or set the approval
label.

The public write scope is the app-authored issues, comments, labels, and the automation pull
requests; everything else stays private in the run report.

For `tokenomics`, `backlog_publish` accepts only a title, body, label set, occurrence, run
identity, and operation matching one pending frozen `tokenomics_window` intent; a quiet, published,
or withheld window refuses further publication. The tokenomics commercial disclosure check runs
before the publisher sanitizer: public findings use disclosure-safe resource or relative values and
never expose tariffs, subscription amounts, billing records, private identifiers, absolute machine
paths, session content, secrets, hidden markers, or reconstructible commercial combinations.
Rejected drafts stay private and are never retried or replaced for that occurrence.

## Performance automation hardening
- Performance evidence confirmations pass only evidence fragments for measured candidate ids; the Host derives candidates, verified gates, and gaps. Research exclusions fail closed; Vitest origin and repeat review runId are verified.
- Freeze validates canonical title/labels; publication rechecks window ownership and lease before each external write and preserves stored label order, ambiguous pending creates, and lost comments with incomplete authors.
- Reconciliation checks full coverage across issues, PRs, active changes, and private records before partial remainders; remainders are rechecked, mechanism tokens must be distinguishing, numeric criteria use token boundaries, and canonical PR criteria conflicts suppress creation.


## Performance round-six hardening
- Publication checks lease ownership with a fresh clock value at each external write; canonical titles use ASCII  -  and freeze rejects mutable date/version/percent suffixes.
- Performance confirmations require critical-path proof, merge/clip criteria/waits explicitly, ignore unconfirmed gap exposure numbers, count recent repeats against confirmed baselines, and registered Vitest evidence receives full descendant exclusions.


### Performance publisher/title follow-through
- Ambiguous pending creates with app/unknown markerless title matches remain pending; lost-reply comments with missing body or incomplete authors remain pending without duplicates. Remainder reconciliation covers all sources and updates gap criteria; freeze rejects mutable dates/ranks/durations/versions/percentages.


### Final performance notes
- Comment authorization recognizes bare CLI app login only with viewerDidAuthor/app identity; unknown bare logins preserve pending comments. Incomplete app/ issue authors stay unknown. Terminal recovery preserves report and researchSessions. Remainders re-check all four existing-work sources, criteria, and D8 materiality. Minimum operators cover word/digit counts and colon forms.
