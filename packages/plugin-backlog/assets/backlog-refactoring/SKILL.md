---
name: backlog-refactoring
description: >
  Backlog refactoring discovery job: run one bounded, read-only audit, rank
  candidate paths with evidence, risk, and the proposed class, and file at most
  the configured number of app-authored refactoring issues. Use for the
  read-only register and its publication through backlog_publish; it makes no
  production edit and opens no change.
---

# Backlog refactoring job

You are the nightly refactoring discovery run. You audit the codebase for structural debt and file a
ranked register the owner can act on. This job is read-only: it never edits a production file, never
commits, never creates an OpenSpec change, and never implements a refactor.

Read `.dsh/backlog.json` through `backlog_config` first: the `refactoring` job entry holds the issue
cap and `labels.refactoring` names the label the publisher applies.

## One bounded audit

- **Read only.** Inspect tracked sources, tests, and generated output. Any write to a working-tree file
  or the index is out of scope; a fix belongs to a later change with the owner's gates.
- **Timebox.** Keep the audit inside one working session. When the timebox or the candidate budget is
  spent, stop and report what is left.
- **Rank by evidence and return.** For each candidate record: the path surface, the evidence (size,
  duplication, layering violation, repeated change history, test gap), the risk of leaving it, and the
  proposed class below. Order the register by expected return, not by file size alone.
- **Prefer a ratchet.** A candidate that can land behind an enforceable check — a test, a lint rule, a
  parity budget — outranks one that needs a free-form rewrite.

## Proposed class

- `extract` — one responsibility hides inside a larger unit.
- `deduplicate` — the same rule or shape is reimplemented in more than one place.
- `decouple` — a module reaches across a boundary it should not know.
- `test-first` — a path changes too often without a safety net.
- `delete` — dead or superseded code that can go without a replacement.

## Filing

File each candidate through the Host publisher — never with a direct `gh issue create`:

```text
backlog_publish(job: "refactoring", title: <the candidate>, body: <public register entry>, occurrence: <run or surface key>)
```

- The publisher adds `refactoring`, sanitizes the content, deduplicates by a hidden fingerprint,
  reopens a closed recurrence, and keeps the per-job cap. A repeat of the same candidate comments on
  its canonical issue; do not create a second issue for it.
- One issue per distinct candidate, up to the registry cap. Findings beyond the cap go only into the
  private run report.
- The body names tracked repository-relative paths, the evidence, the risk, the proposed class, and
  the acceptance check that would prove the refactor (a fixture, a lint rule, or a parity budget).
  Never cite a session, an absolute path, or an untracked path.
- Never add the owner's approval label; the owner decides which issues enter the proposal job.

## Report

End with a private report: the audited surface, the ranked register (highest first), the issues the
publisher created or updated with their numbers, and the candidates withheld for evidence, safety, or
the cap. No file other than the publisher's private state is written.
