# Host load measurement and upstream report boundary

## Measured before the change (2026-12-06)

- The host process that serves `127.0.0.1:3080` used 20.2 s of CPU per 20 s of wall time at six
  active sessions and held about 1.1 GB of resident memory.
- The gap between a step end and the next step start measured 26 s p50, 179 s p90, and 574 s p99 in
  the largest active session. A freshly opened session measured 6-76 s while five other sessions
  were active.
- A local read of a 1.4 KB file took 209 s; edits averaged about 50 s.
- DeepSeek stayed fast: TTFT 1.0-1.35 s p50 and 197-291 output tokens/s over 2026-12-01..06.
- Six root sessions were active at once, one for more than 30 hours with 553 steps; 58 subagent
  sessions existed that day.

## Profile limitation

The packaged Electron Desktop strips `NODE_OPTIONS` (including `--cpu-prof`) from the environment,
and its shell starts a separate `dsh-desktop-host`; a verified CPU profile of the Desktop host is
therefore unavailable. The dev host started by `pnpm dev` is a separate process tree that may inherit
the variable, but that method is unverified. The measured step-gap and tool-latency evidence stands
in place of a profile. A controlled one-versus-four measurement also needs the owner to pause
sessions; an agent session cannot do that.

## Upstream report boundary

Allowed in an upstream report: function names, package-relative paths, the active-session count, and
aggregate timings. Not allowed: absolute machine paths, the raw `.cpuprofile`, credentials, and
session text. Filing the report is a publication and needs the owner's explicit approval.

## After the change

The after measurement is not available in this session: the running Desktop host loads the installed
setup, not this repository build. The owner can record it after installing the change and restarting
the host, at one and four active sessions. The expected values are a host CPU well below one core
and a step gap below two seconds with four active sessions.
