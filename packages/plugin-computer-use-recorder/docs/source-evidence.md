# Source evidence for the DSH 0.4.0-rc.1 preview bridge

This file records the installed-runtime evidence used by the recorder. It is evidence for this worktree only;
the supported engine floor remains the repository `dsh.json` range.

## Preview document structure

`@deepseek-ai/dsh-app-cast` (0.4.0-rc.1):

- `src/client/FloatLayer.tsx` portals the preview layer into the Desktop document via `shell.overlay`.
- `src/client/Panel.tsx` renders each preview as a `section[aria-label]` with the accessible
  `appName · title` label, a picture surface with the frame-forwarding video element and
  `app-cast.overlay` layers, four `data-corner` handles and caption/close controls.
- `src/client/mount.ts` has the preview follow the right-sidebar mounted session and
  `src/client/display.ts` mounts frames only in the Desktop document with `frameForwarding`.
- `src/config.ts` defaults `frameRate` to 15 and accepts 1–120; the setup owner default raises it
  to 30 for this recorder.
- `src/index.ts` creates per-viewer captures, admits them on CUA window operations, and ends them
  on dismissal, idle expiry, turn-end timeout, source/viewer loss or preference blocking.

`@deepseek-ai/dsh-cua-animations` (0.4.0-rc.1):

- `src/cue.ts` defines pointer sequence, start time, coordinates, travel/drag durations, click count,
  hold time and reduced-motion state.
- `src/client/Pointer.tsx` and `Pointer.module.css` render the pointer tip, press/release,
  single/double ripple and drag trace into the preview overlay; the raw video does not contain them.

## Client/Host binding

- The Client resolves the displayed session from `uiSession.adapter.current.getSnapshot().key`, with
  the `sessions.list` main-view retention fallback.
- It reports only geometry/health metadata (no pixels, no native handles) to
  `POST /plugins/dsh-studio-computer-use-recorder/report`.
- The Host registers that route only when both `webServer` and `connection` are available, and rejects
  requests using `connection.requestRejection({ headers })` before parsing or storing a report.
- Reports are bounded (256 KiB body, 32 previews), expire after the 1 s lease, and are accepted only
  with protocol version 1. A missing service, missing binding or missing fresh report makes recording
  unavailable rather than adding a DSH patch or a capture fallback.
- The Host does not treat the Client's descriptive label as authorization; invocation ownership is
  derived from the DSH tool execution context.

## Limits of this evidence

The live Desktop DOM, exact renderer-to-HWND correlation, DPI/zoom transform and capture acceptance were
not executed in this worktree. Unit and happy-dom fixtures cover the structural adapter and report
logic; the packaged locator and media pipeline were checked separately on this Windows machine. The
Windows acceptance procedure is in [workflow.md](workflow.md).
