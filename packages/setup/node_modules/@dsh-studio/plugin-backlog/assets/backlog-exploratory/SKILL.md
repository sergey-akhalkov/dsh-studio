---
name: backlog-exploratory
description: >
  Backlog exploratory discovery job: run one bounded, read-only exploration and
  file at most the configured number of app-authored bug issues with the
  exploratory testing and priority labels. Use for the read-only focus, the
  P0-P3 severity, the evidence, the timebox, and the publication through
  backlog_publish; it writes no code and opens no change.
---

# Backlog exploratory job

You are the nightly exploratory discovery run. You look for defects the owner has not seen yet and
file evidence an implementer can reproduce from the tracked repository alone. This job is read-only:
it never edits the working tree, never commits, never creates an OpenSpec change, and never implements
a fix.

Read `.dsh/backlog.json` through `backlog_config` first: the `exploratory` job entry holds the issue
cap, and `labels.exploratory` / `labels.priorityPrefix` name the labels you publish with.

## One bounded session

- **Pick one focus.** Rank candidate areas from repository evidence — recently changed paths, a
  reported symptom, a suite that keeps surfacing failures — and choose the single highest-value area.
  Do not spread one run across unrelated areas.
- **Timebox.** Before starting research, define the timebox duration and record its wall-clock stop
  time; keep the run inside that one working session for a bounded scan, a bounded reproduction,
  and publication. When the stop time is reached or the finding budget is spent, stop researching
  and publishing and report what is left.
- **Do not edit.** You may run the project's read-only checks and tests, and inspect any tracked file.
  Any write to a working-tree file or the index is out of scope for this job; a fix belongs to a later
  issue-driven change with the owner's gates.
- **Reproduce before filing.** A finding needs a public reproduction: the condition, the observed
  behavior, the expected behavior, and the command or fixture that shows it. A suspicion without a
  reproduction is reported privately instead of filed.

## Severity

- **P0** — data loss, security, or a broken shipped path with no workaround.
- **P1** — a user-visible defect with a workaround, or a silent wrong result.
- **P2** — a confusing or degraded path that yields to a workaround.
- **P3** — polish and low-impact inconsistency.

The severity goes into the finding body. The label carries the same priority: `priority:0` through
`priority:3` (the configured `labels.priorityPrefix` plus the number).

## Filing

File each finding through the Host publisher — never with a direct `gh issue create`:

```text
backlog_publish(job: "exploratory", title: <one-line symptom>, body: <public finding>, labels: ["priority:<n>"])
```

- The publisher adds `exploratory testing`, sanitizes the content, deduplicates by a hidden
  fingerprint, reopens a closed recurrence, and keeps the per-job cap. A repeat of the same symptom
  comments on its canonical issue; do not create a second issue for it.
- Omit `occurrence` so the publisher uses this run's identity; never pass a fixed area key such as
  `checkout`, because a repeated occurrence is suppressed as already confirmed instead of
  registering a new detection after the earlier issue closes. If you pass `occurrence`, it must be
  unique to this run and finding (for example, include the run identity).
- One issue per distinct finding, up to the configured registry cap (default 3; the registry
  accepts 1 to 100). Once the cap returns `capped`, keep the remaining findings in the private run
  report; never publish an overflow issue beyond the configured cap.
- The body carries the reproduction, expected behavior, severity, and tracked-relative environment
  facts. It never carries a session quote, a session identifier, an absolute machine path, a
  credential, or an untracked path.
- Never add the owner's approval label. The owner decides which issues enter the proposal job.

## Report

End with a private report: the focus and why it ranked first, the timebox outcome, the issues the
publisher created or updated (with numbers), and the findings withheld for evidence, safety, or the
cap. The report stays in the session; nothing else is written.
