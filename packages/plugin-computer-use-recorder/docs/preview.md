# Preview observer

The Client half is a non-rendering observer. It does not mount a video, create a capture, or alter DSH styles.

## Supported structure

The observer looks for a DSH preview panel with all of these characteristics:

- a `section[aria-label]` carrying the application/window label;
- the four `data-corner="nw|ne|sw|se"` resize handles;
- a descendant `<video>` element;
- `aria-busy` not set to `true` for an active stream.

The current preview implementation portals these panels into the Desktop document. The observer records each panel's
bounding rectangle, visibility, occlusion at five sample points, hover/focus chrome state and
`requestVideoFrameCallback` presentation cadence. Panels are given ephemeral opaque selectors; labels are descriptive
and are never authorization credentials.

If a future DSH release changes this structure, the panel is not reported. The Host then returns
`preview_unavailable` rather than guessing a rectangle. Generated CSS class names are not used as selectors.

## Session and transport

The observer resolves the displayed session from `uiSession.adapter.current` and falls back to the `sessions` list's
main-view retention. It posts a bounded JSON report to:

`POST /plugins/dsh-studio-computer-use-recorder/report`

The Host registers this route only when `webServer` is present, with the web server's default authenticated
access (`auth: 'required'`), which admits requests carrying DSH's live browser credential. It rejects bodies
above 256 KiB and accepts at most 32 previews. Reports expire after the 1 s lease. They contain no pixels,
no native handles, no titles beyond the panel's own accessible label and no executable paths.

## Geometry and chrome policy

The Host multiplies CSS coordinates by the reported device-pixel ratio and correlates the result with a visible,
unminimized DSH `Chrome_WidgetWin` window reported by the Windows locator. It validates that the preview lies inside
that client area, then captures the whole DSH window at its native physical pixel dimensions. The window rectangle is
fixed for the whole recording.
Moving, resizing, changing zoom/DPI, hiding, covering with DSH UI, or revealing caption/close chrome through hover or
focus invalidates the recording. Chrome is not hidden with injected CSS.

Presence, visibility, chrome/occlusion and streaming state decide eligibility and keep an active take alive. Measured
presentation cadence is reported for status and recorded in metadata, but low cadence or presentation gaps never
invalidate a preview, reject a take or fail finalization. The output defaults to the native window pixels at 24 fps
(configurable from 10 to 30 fps); fixed output mode can instead use even edges from 240 to 1440. The setup configures
app-cast at 30 fps.

The preview source is bounded by its own CSS size (360 px default, 240–720 px range, also constrained by the Desktop
viewport). That CSS size bounds the preview's own rendered pixels, not the native full-window capture. The observer does
not move, resize or focus the preview.

## Verification status

The structural adapter and authenticated report path are implemented and their pure selection/report logic is tested.
The live DSH Desktop document and the exact renderer-to-HWND correlation still require the Windows acceptance run
described in [workflow.md](workflow.md).
