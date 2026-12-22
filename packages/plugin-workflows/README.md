# @dsh-studio/plugin-workflows

Read-only Workflows tab for the DSH conversation view: the shadow trigger
catalog, the observed session events, projected runs, the Why-not rows, and
health for the active workspace.

## Entry

The Workflows tab is the entry point. The host exposes no command that opens a
conversation view, so this bundle registers no Start or slash command; adding
one would require a host command surface for conversation views. The tab sits at
order 30, after Chat, Trajectory, and Observability.

The session header carries an interactive review panel: `N reviews` (singular
`1 review`) with the shell's 14px ongoing spinner while a review is starting or
running, otherwise a static review glyph, in the same 28px pattern as the
subagent and background-job counters. Clicking, pressing Enter, or ArrowDown
opens a measured fixed-position panel (no CSS anchor dependency) listing the
session's reviews newest-first; each two-line row names the review and the
change it reviews, shows a running/waiting/verdict chip, and expands to the
verdict summary or the live assignment preview. Settled reviews are retained from
the host tail and the durable `.dsh/workflows/records/**` files (bounded to 200)
until the owner dismisses them or clears the finished list; dismissals are
remembered by run id and status in guarded local storage, merged across
controls. The panel starts no review and no poll of its own, reuses the shared
live-review read, keeps its last state on a failed read, and marks its session as
the active subscription so the next bounded batch reserves that session and
rotates the other subscribers.

## Review display

`reviewDisplay` (`quiet` | `parent`, default `parent`) selects an external
review start's delivery. `quiet` uses caller delivery: no new
`delegation:<rule>` catalog row and no service settlement notice, with the
engine forwarding one notice per published activation (verdict answer; a
non-completed result's partial text, actual stop reason, and diagnostic; a
generic error for a rejection). `parent` keeps the row and the service notice,
and in-process providers always keep parent delivery. Rows recorded before a
display change stay.

Quiet is gated on teardown safety and bound to the running host's
`profileContext` install anchor (the adjacent `@deepseek-ai/dsh` manifest), not
the shell environment. The recorded probe for DSH 0.2.2-rc.5 woke an idle parent
but started a turn during a real descendant drain, so quiet stays disabled and
the owner default remains `parent`; an explicit `quiet`, another version, an
unreadable identity, or a failed probe resolves to parent delivery before the
start, and a later host upgrade needs a new probe.

## Data

Everything is local and read-only: bounded JSONL under `.dsh/workflows/events`,
projected records from `.dsh/work-checkpoints` and `.dsh/workflows/records`, and
OpenSpec review records. Secrets are redacted before a record is stored or
served, and record links are served only from allowed record directories inside
the session workspace.

## Diagnostics, counters, and close warning

Every journal record stays within 4,096 UTF-8 bytes. Oversized trigger-heavy records
first aggregate equivalent evaluations into one retained row with a positive
`count` (absent means one); if the record still does not fit, it keeps
`truncated: true`, an exact `omittedCount` (including multiplicities) and
`omittedMatched`, preferring run-linked evaluations and errors. Retained run links
keep their exact identity; omitted summaries never manufacture a trigger, a
definition or a run link.

The trigger read API and the Workflows view weight counters by `count`, treating
absent counts as one. Per-definition counts may carry `incomplete: true` when
omissions prevent exact attribution, and the session's omitted diagnostics are
shown separately from definition and group totals so they are not assigned to a
definition or double counted. A matched evaluation recorded only in the omitted
summary still makes the session healthy without creating a definition counter.
Historical version-one records without these fields remain readable unchanged.

A close preparation that reaches its 30-second deadline publishes a bounded,
session-scoped `closeWarning` with the affected turn, phase, elapsed duration,
processed and total changes, queue wait and termination reason. The status line
shows a warning badge and its details name the outstanding mandatory reviews and
turn-bound obligations; the warning is diagnostic only and cannot represent a
review verdict, approval or completed obligation. It leaves the listener state
`healthy` or `waiting` rather than `listener-down`, and `journal-readonly` is
reported only from actual journal append or probe failures. The warning survives
synthetic close retries while the host retains it, clears when the host clears
it, and never crosses sessions; the historical journal records and unfulfilled
turn-bound outcomes stay readable after recovery. A successful journal append or
probe restores `journalWritable` without a plugin reload.

## Step preparation timing

`agent/step-phases` journal records carry the paired marks of one recorded step,
and the Workflows view shows them under **Step preparation**. One record per step
is written when the next step starts or the turn stops, so the list of surviving
events keeps its order and a running turn stays readable. Every mark shares the
journal clock; a phase with a start and an end is measured, a mark with no end is
shown as `Not measured`, and a measured zero stays `0 ms`. Prompt text is never
part of a timing record.

| Phase                     | Interval                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `queue-wait`              | the event was observed until its record started: time spent behind earlier events of the same session |
| `history-seeding`         | reading the authenticated run history to restore the session's trigger identities                     |
| `history-verification`    | verifying the authenticated run history for a tool admission, before shared access                    |
| `shared-wait`             | from requesting the workspace's shared admission access until it was acquired                         |
| `shared-hold`             | from acquiring shared admission access until releasing it (other admissions wait for this interval)   |
| `intent`                  | classifying the step's intent and preparing its runs                                                  |
| `fingerprint`             | the implementation fingerprint taken before the recorder, entry to return                             |
| `recorder`                | the recorder's own work, from `record()` entry to its return                                          |
| `listener:<event>:before` | the listener's own work before it delegates with `next()`                                             |
| `listener:<event>:after`  | the listener's own work after `next()` returned, until it exits                                       |

An unfinished pair marks the step `interrupted`; a journal written before phase
timing has no such record, so the section reports no measured step instead of
inventing one. Reading the section is a plain GET of the existing journal and
starts, steers, or delays nothing.
