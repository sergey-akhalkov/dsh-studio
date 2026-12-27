---
name: computer-use-recording
description: Record the visible DSH Computer Use preview on Windows as a smooth GIF with the DSH pointer, clicks and drag feedback, without screenshots or another permission prompt. Use when asked to record Computer Use, capture a UI demonstration, or attach visual proof to a PR.
---

# Computer Use recording

Use the Windows-only `computer_recording` tool. It captures the DSH preview window through Windows Graphics Capture. Do not replace it with `window.getScreenshot`, repeated screenshots, or a separate recorder.

## Before recording

1. Load the `computer-use` skill and use an already-authorized, sanitized application and test data.
2. Open the invoking session in DSH's right sidebar so its preview is visible.
3. The GIF defaults to 720×576 regardless of the preview CSS size; enlarging the preview toward its 720 CSS-pixel maximum still improves source legibility. Output size, weight, frame rate and optional maximum duration are set in Settings → Plugins → Computer Use recorder (defaults: 720×576, 20 MB, 24 fps, duration empty = no limit).
4. Move the real pointer away and remove focus from the preview so its caption and close button stay hidden. Keep the DSH window visible and unminimized.
5. Do not move or resize the preview, change sessions, or open DSH dialogs or menus over it during recording.
6. Call `computer_recording` with `operation: "status"` and check that the target preview is eligible. The preview must already be streaming.

No recording consent question is shown. The underlying Computer Use authorization and file policy still apply.

## Record

1. Call `computer_recording` with `operation: "start"` and a unique `requestId`. If `status` lists several previews, pass the chosen opaque `target` selector (or its exact label).
2. Wait for the result to report `recording`. If it reports unavailable, fix the prerequisite; never fall back to screenshots.
3. Perform the demonstration in the same turn. Pause only while the preview stays active.
4. Call `computer_recording` with `operation: "stop"` and the returned `recordingId`. Wait for the saved GIF and metadata paths.
5. Inspect the GIF: readable content, pointer travel, single/double clicks, drag trace, scroll feedback, and full duration. Cancel or retry only after fixing the problem; do not replay actions automatically.

## Limits and failures

- Output is GIF only, defaulting to 720×576 at 24 fps and at most 20 MB (20,000,000 bytes). There is no default duration cutoff: record until `stop` unless a limit is configured or passed for this call. Plugin settings configure width/height (even 240–1440 px), maximum weight (0.1–20 MB), frame rate (10–30 fps) and optional maximum duration in seconds (empty by default = no limit); saved values apply to new recordings. A per-call `maxDurationSeconds` may set a limit when none is configured or lower the configured limit. Reaching an explicit duration limit fails without saving a partial GIF. Encoding may lower resolution and spatial quality to fit; it never lowers the configured fps, shortens, or accelerates the clip.
- Use `cancel` to discard an unfinished recording. A saved artifact is not deleted by cancel.
- A preview that is closed, hidden, covered by DSH UI, hovered/focused (chrome visible), or moved/resized makes the recording fail without publishing a partial GIF.
- Low presented cadence or presentation gaps never make the preview unavailable or destroy a recording. The output defaults to 24 fps and the setup configures app-cast at 30 fps.
- Only the DSH preview picture is saved, never the rest of DSH. Audio, automatic redaction, and editing are not provided.

## Attach to a PR

The saved GIF is local evidence. Saving does not authorize an upload, commit, or PR modification. Confirm the user's publication authorization and the destination's size limit, upload through an available authorized mechanism, and reference the actual resulting URL. A local path is not an attachment. If no authorized upload mechanism exists, return the local paths and mark the attachment as pending.
