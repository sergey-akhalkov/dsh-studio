# Proposal

## Why

Owner corrections and review findings often identify a problem after the specification, implementation, or review that could have prevented it. A weekly retrospective can turn that evidence into testable improvements while the evidence still exists, and show which improvements matter across independent sessions.

## What Changes

- Add an opt-in `session-retro` skill and Host evidence tool. An owner-created Harness task starts a fresh session weekly to examine completed sessions in this repository, including subagents, after 24 hours of inactivity.
- Give one agent a bounded digest of owner feedback, review findings, checkpoints, and change artifacts. Each recommendation must identify an earlier intervention and an observable way to tell whether it helped.
- Keep the backlog in `sergey-akhalkov/dsh-studio` GitHub issues labeled `retro`. Check open and closed issues, comments, and active changes before creating at most three issues per run.
- Record independent recurrences on the existing issue, raise its priority, close it after four quiet windows, and reopen it when the idea recurs.
- Check privacy and implementation completeness before publication. Read the issue back afterward so that losing local sessions and workflow records cannot strand the implementer.

## Capabilities

### New Capabilities

- `session-retro` — A recurring, evidence-backed retrospective that maintains publication-safe process improvement issues.

### Modified Capabilities

## Impact

The change adds a Host-only plugin, a repository-side publication script, setup defaults, generated bundle files, tests, and operator documentation. It uses the existing Host session-query service, `gh`, and the OpenSpec CLI. The owner provisions the GitHub labels and weekly Harness task. The retrospective’s public write scope is limited to retro issues in this repository.
