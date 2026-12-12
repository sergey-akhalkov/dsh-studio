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

The job skills are `backlog-proposal`, `backlog-exploratory`, `backlog-refactoring`, and
`backlog-retro`; the implementation and monitor jobs ship their own skills.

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
- Every job has a `kind` (`proposal`, `discovery`, `implementation`, `monitor`), a `skill`, an
  `enabled` flag, an rrule (one `DTSTART` line and one `RRULE` line), and a `cap`. Exactly one
  monitor entry is allowed.
- `app` is required for the preflight; `repository` defaults to `gh repo view`; `checkout` defaults to
  a sibling directory `<main>-automation`.
- `labels.approval` is the owner's selection gate. The automation never sets it.

## Writes, claims, and state

Every read and write uses the app's installation token minted for the run: `gh` runs with
`GH_TOKEN` set to it, and the REST calls carry `Authorization: Bearer <token>`. Never run an
automation write with the owner's `gh` credentials, and never print the private key or a token.

The state lives in the automation checkout's git-ignored `.dsh/backlog/`: one lease per job, the
checkout lock, batch journal, presentations, approvals, identities, claims, and publication
fingerprints. The main checkout and its index stay untouched.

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
marker plus a stable fingerprint. A repeat adds one comment to the canonical issue; a closed
recurrence is reopened first; a replay of the same occurrence sends nothing. The per-job cap counts
new issues per run. Never edit an issue body, delete an issue, or set the approval label.

The public write scope is the app-authored issues, comments, labels, and the automation pull
requests; everything else stays private in the run report.
