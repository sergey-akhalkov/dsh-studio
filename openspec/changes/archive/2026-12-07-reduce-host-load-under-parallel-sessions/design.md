# Design

## Context

One Node host process runs every session's agent loop. Per step it appends and compresses the
session log, delivers the log to the DeepSeek file API for prompt caching, writes workflow journal
events, broadcasts transcript changes, and runs plugin hooks. The same process also serves the
workflows change watcher and the Hindsight export scheduler.

The measured host process used 20.2 s of CPU per 20 s of wall time at six active sessions. The
DeepSeek route stayed fast, so the gap is host work, not the model. Restarting the host cleared the
queue for a while and the same load returned with the same number of active sessions.

## Goals

- Remove the repository-side costs that run on every edit batch and every export interval.
- Keep the existing turn-close, archive, and review gates intact.
- Record enough evidence to name the upstream hot spot or to state why the profile is unavailable.

## Non-Goals

- Implementing session-log delivery or UI broadcast changes in this repository.
- Changing the DeepSeek model, provider, or reasoning effort.
- Releasing the setup.
- Restarting or reloading a live host from an agent session.

## Decisions

### D1 - Exclude archived file rescans but keep the archive-move event (implemented in the working tree)

`snapshot()` never recurses into `openspec/changes/archive` and never hashes archived files. It
lists the archive root once per reconcile and adds one synthetic entry per archived change
directory at `openspec/changes/archive/<name>`. A move into the archive therefore emits exactly one
`created` event for that path, which the `openspec-change-archived` shadow trigger matches. An edit
inside an already archived change changes no entry and emits nothing. The watcher attaches watches
only for active change directories, so a reconcile hashes about thirty files instead of 2392 and
attaches 133 fewer watches.

Alternative: keep the archive but hash only active files. Rejected: it keeps 133 watches and still
lists the archive on every batch. Alternative: disable the watcher. Rejected: the turn-close
condition needs active change edits.

### D2 - Add a bounded failure backoff to the export scheduler

`createExportScheduler` keeps the failure count and the next allowed attempt time. A cycle that
returns `outcome: "failed"` sets the cooldown to the minimum backoff and doubles it on each
consecutive failure up to the maximum. A successful cycle resets the count and the cooldown. While
the cooldown is active, `run("interval")` and `run("idle")` return `undefined`; `run("dispose")`
still starts one final best-effort cycle. The defaults are a five-minute minimum and a one-hour
maximum, and the options expose both values so tests and a profile can tune them.

Alternative: increase only the interval. Rejected: a healthy server would export less often.
Alternative: stop exporting on failure. Rejected: the export is the owner's backup path and a later
cycle must recover.

### D3 - Profile the host and report upstream

A verified profile of the Desktop host is unavailable: the packaged Electron app strips
`NODE_OPTIONS` (including `--cpu-prof`), and the Desktop shell starts a separate
`dsh-desktop-host`. The dev host started by `pnpm dev` is a separate process tree that may inherit
the variable, but that method is unverified. Until a verified method exists, the task records the
measured step-gap and tool-latency evidence and the reason, and does not claim a profile. The
upstream issue names the affected DSH core path; the fix is not attempted here.

Alternative: patch the DSH core from this repository. Rejected: those modules are not in this
repository.

## Alternatives

- Cap concurrent sessions at one. Rejected as the only fix: it is an operational workaround, not a
  product behavior, and it leaves the host unable to run the owner's normal workload.
- Move the export cycle to a child process. Rejected for this change: it is a larger lifecycle
  change; the backoff removes the repeated heavy cycle with fewer moving parts.
- Disable the workflows watcher. Rejected: it feeds the turn-close condition.

## Risk posture

- The watcher event carries a path only; no archived file content is read, hashed, or watched.
- The profile is a local file. An upstream report may include function names, package-relative
  paths, the session count, and aggregate timings. It must not include absolute machine paths, the
  raw `.cpuprofile`, credentials, or session text. Filing the report is a publication and needs the
  owner's explicit approval.
- The export backoff writes no user data and leaves the previous snapshot in place; the only new
  state is an in-memory cooldown, lost on restart.
- No host restart is performed from an agent session; the controlled measurement is an owner action.

## Risks and Trade-offs

- Archived changes produce no watcher event. The flow already treats the archive as final, and the
  archive gate still reads it directly.
- An export snapshot can lag during a Hindsight outage. The cooldown keeps the previous snapshot and
  avoids stacking failed full-bank exports on the host.
- The profile needs a host restart with a profiling flag. That restart is a separate owner action,
  never an agent action.
- The watcher change is already in the working tree and uncommitted; the apply phase must verify it
  and commit the generated output with the source.
