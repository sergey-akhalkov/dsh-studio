---
name: rtk
description: >
  Use for RTK diagnostics or full-output recovery. Shell stdout is compressed automatically after a
  successful native command; explicit rtk prefixes are optional.
---

# RTK output compression

The plugin compresses model-visible shell output after the command has run natively. It does not
change or rerun commands. The managed RTK runtime is refreshed from official releases in the
background.

## Normal workflow

- Run the native command you actually need, for example `pnpm exec vitest run` or `git diff`.
- Do not prefix commands with `rtk` just to save tokens. Explicit prefixes are optional and use an
  `rtk` executable on PATH, not the managed runtime.
- A clean, successful foreground `pwsh` or `bash` result can end with:

  `[rtk compressed output; original: <path>]`

  The stdout before that marker was filtered by a deterministic RTK pipe filter. Read the file at
  the reported path only when the condensed form lacks a detail you need.
- stderr, non-zero exits, timeouts, aborted calls, truncated streams and background-job handles are
  returned unchanged.

## Recovery and safety

- Do not rerun a mutating command just to get more output. Read its saved original instead.
- Never run `rtk trust` or load project-local filters; the automatic path uses built-in pipe filters.
- Do not put secrets, credentials or private paths in examples or command lines.
- `rtk --version` and `rtk gain` report the CLI on PATH, which may differ from the plugin's managed
  copy. The plugin keeps telemetry disabled for its own pipe calls.
