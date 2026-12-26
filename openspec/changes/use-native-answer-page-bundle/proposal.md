# Proposal

## Why

Answer pages currently vendors the complete answer-me-with-html skill and renderer at 0.5.10.
Upstream already ships a native DSH bundle, so that copy duplicates ownership, pins the setup to an
older release, and needs a dedicated refresh script and provenance lock. The valuable local code is
the DSH policy and proactive trigger, not the renderer.

## What Changes

- Install the native `answer-me-with-html` bundle as a second commit-pinned third-party bundle,
  alongside the setup and before its defaults layer.
- Make `@dsh-studio/plugin-answer-page` an adapter over the installed upstream skill: it keeps the
  DSH catalog description, appends the deployment policy, and points paths at the installed skill
  directory without shipping upstream bytes.
- Shadow the upstream bundled skill candidate at rank 550 so a local user or project skill still
  wins, and list nothing when the native bundle is absent.
- Remove the vendored assets, lock file, updater script, machine-path exception, and the
  `answer-page:update` command.
- Replace the release inventory row with a commit-pinned `answer-me-with-html` bundle row and require
  the dependency automation to assess adapter-policy compatibility before treating a bump as routine.
- Update the Answer pages and install documentation and the OpenSpec Explore guidance to refer to the
  installed skill and renderer.

## Capabilities

### Modified Capabilities

- `answer-pages`: the native upstream bundle owns the skill, renderer, references, and licenses; the
  plugin becomes an adapter and trigger over that installed skill while preserving workspace,
  offline, presentation, fallback, and Explore requirements.

## Impact

- The full installer installs and selects one additional pinned git bundle.
- The setup package no longer carries upstream content; only the adapter code and trigger remain.
- The dependency dashboard and dependency-update job track a commit pin and require an
  adapter-policy finding before readiness.
- Existing profile overrides (`alwaysOn: false`, row disable, local skill overrides) keep their
  meaning with the installed native bundle.
