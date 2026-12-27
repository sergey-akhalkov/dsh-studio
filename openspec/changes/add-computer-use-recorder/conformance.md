# Implementation conformance snapshot

This snapshot accompanies the OpenSpec planning artifacts. It records what was implemented and what
remains unverified; it does not mark the change archived or release-ready.

## Delivered

- Host+Client bundle `@dsh-studio/plugin-computer-use-recorder`, one `computer_recording` tool and lazy
  `computer-use-recording` skill.
- Authenticated bounded Client report endpoint, session lookup, preview structural adapter, geometry,
  visibility, chrome and occlusion reporting, and presentation-cadence telemetry.
- Host lifecycle with owner-derived access, idempotent starts/stops, conflicting-request rejection,
  bounded terminal cache, renderer/session capacity, cancellation, process-tree cleanup, disposed-plugin
  cleanup, and rolling/final preview-health checks.
- FFmpeg `gfxcapture` command with explicit HWND, cursor exclusion, fixed crop, 25 fps FFV1/Matroska
  staging; packaged FFmpeg (including `dup_frames`) and gifski 1.34.0; runtime qualification and verified
  unpacked cache.
- gifski candidate ladder, exact 20,000,000-byte admission, GIF structure/timing validation, coalesced
  static playback, no-fit cleanup and `recording.gif`/`recording.json` atomic publication.
- Setup defaults (`app-cast.frameRate: 30` and complete recorder limits), generated setup files,
  README/plugin/install documentation, runtime provenance/license files and unit/fixture coverage.

## Checks run in this worktree

- Narrow recorder suite: 11 test files, 56 tests passing at the time of the latest recorded run.
- `tsc -p tsconfig.check.json --noEmit`, `node scripts/build.ts`, `node scripts/generate.ts`,
  `node scripts/generate.ts --check`, `node scripts/validate-repo.ts`.
- Earlier full repository batch: 244 files / 4,302 tests passed, 3 skipped; `validate-installer` passed on the
  stabilized tree after setup generation. These broad checks should be rerun after any further source
  change.
- Disposable WinForms window checks: real `gfxcapture` + FFV1 capture, packaged gifski finalization, and
  moving/static 2 s GIF outputs. These are not DSH-preview acceptance.

## Explicitly unverified / remaining

- Live DSH Desktop preview DOM, renderer-to-HWND mapping, DPI/zoom crop and multi-session behavior.
- Windows acceptance matrix with a throwaway profile and sanitized application; protected/minimized
  capture behavior.
- Live user-permission/no-prompt behavior in the installed Desktop profile.
- Release signing and legal review of FFmpeg (GPL build) and gifski (AGPL) redistribution obligations.
- Remaining OpenSpec checkboxes (live capture, acceptance, some client overlap and storage edge cases)
  are intentionally left unchecked; see [tasks.md](tasks.md).

## Final conformance disposition

The implementation, generated setup output, source evidence and fixture coverage have been reviewed against
`proposal.md`, `design.md`, `specs/computer-use-recording/spec.md` and `traceability.md`. The review fixed
window identity/position matching, complete DSH-window geometry drift detection, final preview-health
confirmation, bounded terminal caching, process-tree termination, runtime capability qualification, visible
capture-border retention (`display_border=1` with client-area `capture_border=0`), first-frame progress
admission and synthetic leading black-frame trimming.
The remaining unchecked items are deliberately not claimed: live DSH Desktop composition, the Windows
acceptance matrix, visual pointer/click fixture decoding, and release signing/licensing review. This is an implementation review,
not an archive or release approval.
