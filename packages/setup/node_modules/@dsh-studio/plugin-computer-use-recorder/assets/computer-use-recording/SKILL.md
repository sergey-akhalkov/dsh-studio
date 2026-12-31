---
name: computer-use-recording
description: Record the visible DSH Desktop window on Windows as a smooth MP4/H.264 video with DSH content and pointer/click feedback, without screenshots or another permission prompt. Use when asked to record Computer Use, capture a UI demonstration, or attach visual proof to a PR.
---

# Computer Use recording

Use the Windows-only `computer_recording` tool. It captures the visible DSH Desktop window natively through Windows Graphics Capture at the window's real pixel size and saves a silent MP4/H.264 video (`recording.mp4`). Do not replace it with `window.getScreenshot`, repeated screenshots, or a separate recorder.

## Before recording

1. Load the `computer-use` skill and use an already-authorized, sanitized application and test data. The whole DSH window is recorded, including chat, sidebars and the preview panel; keep secrets and unrelated private content out of view during the take.
2. Open the invoking session in DSH's right sidebar so its preview is visible.
3. Output defaults to native window pixels, so the recorded DSH content is rendered at real size without upscaling the preview. Output size, weight, frame rate and optional maximum duration are set in Settings → Plugins → Computer Use recorder: choose **Window size (native)** (default) or **Specify resolution** with width/height (even 240–1440 px, fixed-mode defaults 720×576), weight default 20 MB, frame rate default 24 fps, duration default empty = no limit. Enlarging the preview toward its 720 CSS-pixel maximum still helps the live human view but does not change the native window capture size.
4. Move the real pointer away and remove focus from the preview so its caption and close button stay hidden. Keep the DSH window visible and unminimized.
5. Do not move or resize the preview, change sessions, or open DSH dialogs or menus over it during recording.
6. Call `computer_recording` with `operation: "status"` and check that the target preview is eligible. The preview must already be streaming.

No recording consent question is shown. The underlying Computer Use authorization and file policy still apply.

## Record

1. Call `computer_recording` with `operation: "start"` and a unique `requestId`. If `status` lists several previews, pass the chosen opaque `target` selector (or its exact label).
2. Wait for the result to report `recording`. If it reports unavailable, fix the prerequisite; never fall back to screenshots.
3. Perform the demonstration in the same turn. Pause only while the preview stays active.
4. Call `computer_recording` with `operation: "stop"` and the returned `recordingId`. Wait for the saved MP4 (`output.video`) and metadata paths.
5. Inspect the saved MP4 at its saved size: DSH content must be readable, with pointer travel, single/double clicks, drag trace, scroll feedback, and full duration. Cancel or retry only after fixing the problem; do not replay actions automatically.

## Limits and failures

- Output is a silent MP4/H.264 (High profile, 8-bit 4:2:0) video only, defaulting to the native DSH window pixel dimensions at the configured frame rate (24 fps by default) and at most 20 MB (20,000,000 bytes). The raw capture is native and lossless; only the final MP4 is compressed. The encoder starts at the full target size with CRF 18 (slow preset) and may raise CRF first (20, 22) before lowering resolution or quality to fit the weight limit; it never lowers the configured fps, shortens, or accelerates the clip. In fixed mode it uses the specified width×height (even 240–1440 px); native mode uses the real window dimensions. Plugin settings also configure maximum weight (0.1–20 MB), frame rate (10–30 fps) and optional maximum duration in seconds (empty by default = no limit); saved values apply to new recordings. There is no default duration cutoff: record until `stop` unless a limit is configured or passed for this call. A per-call `maxDurationSeconds` may set a limit when none is configured or lower the configured limit. Reaching an explicit duration limit fails without saving a partial MP4.
- The lossless `capture.mkv` master is deleted after a successful validation and save, so the saved directory contains only `recording.mp4` and `recording.json`. If deletion or validation fails, no artifact is reported as saved.
- H.264 4:2:0 reduces spatial color detail: tiny saturated colored text and thin colored lines may look slightly softer. Inspect colored text at 1:1; if it is unreadable, fix the view or re-record rather than assuming the master is retained.
- Use `cancel` to discard an unfinished recording. A saved artifact is not deleted by cancel.
- A preview that is closed, hidden, covered by DSH UI, hovered/focused (chrome visible), or moved/resized makes the recording fail without publishing a partial MP4.
- Low presented cadence or presentation gaps never make the preview unavailable or destroy a recording. The output defaults to 24 fps and the setup configures app-cast at 30 fps.
- The whole visible DSH window is saved, including chat/sidebar content and preview overlays. Audio, automatic redaction, and editing are not provided; keep secrets out of view.

## Attach to a PR

The saved MP4 is local evidence. Saving does not authorize an upload, commit, or PR modification. Confirm the user's publication authorization and the destination's size limit, upload through an available authorized mechanism (for example `gh pr comment --attach recording.mp4`), and reference the actual resulting URL. A local path is not an attachment. If no authorized upload mechanism exists, return the local paths and mark the attachment as pending.
