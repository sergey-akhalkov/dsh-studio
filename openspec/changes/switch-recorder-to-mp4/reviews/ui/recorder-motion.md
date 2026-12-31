# Final motion evidence — switch-recorder-to-mp4

- **Commit under test**: `c5cf8e0eaa3e5f637de56cc32ed71cc0a253b273` (integration PASS tree; no code change after task 4.5)
- **Artifact**: [recorder-motion.mp4](recorder-motion.mp4) — 303,068 bytes, 1264×852, H.264 High/yuv420p, 20 fps, 320 frames, 16,000 ms, no audio, SHA-256 `4AFBF672300CD00D606A7495C983140C7FB0AC469501C7BA6BE1F7D1EC1D53C4`
- **Supporting saved artifact**: [recorder-demo.mp4](recorder-demo.mp4) — 12,875 bytes, 480×320, H.264, 20 frames, 2,000 ms, SHA-256 `FBCA66512674598B59F3E43EDD0DA83DC22CB9502C87983C8175C03175AD2A56`
- **Environment**: Windows x64, Microsoft Edge in app mode, dark theme, window viewport 1264×852 (page viewport 1264×821), plugin version `11.1.0-rc.3`, packaged FFmpeg from the final tree
- **Command**: `node scripts/dev.ts` from this worktree (separate `.dsh-dev` web-development profile; the live Desktop profile was not modified or reloaded), then `node .tmp/answers/record-motion.mjs` with Windows Graphics Capture of the Edge window and `NativeEncoder`
- **Machine record**: [recorder-motion.json](recorder-motion.json)

## Scenario and live first-time-user audit

1. **Configure page (0–3.4 s)**: Plugins → `dsh-studio` → filter `recorder` → **Computer Use recorder** Configure page. The live page shows video terminology in the plugin description, output size, width/height hints ("Fixed-resolution video width/height in pixels…") and file size hint ("Maximum MP4 file size…"), with native width/height fields disabled. No GIF wording is shown. The sidebar is collapsed so unrelated session titles are absent; no address bar, token, credentials or unrelated content is in the frame.
2. **Scroll to the full settings (3.4–5.4 s)**: frame rate, max duration, the output note ("The H.264 encoder may raise CRF or downscale the result… the lossless capture.mkv is removed…") and the initially disabled Save/Discard controls are visible and wrap cleanly; spacing and typography match the surrounding Plugins page.
3. **Changed setting and save feedback (5.4–9.7 s)**: frame rate changes from 24 to 25, Save becomes enabled, then shows **Saving…** and **Saved. New recordings use these settings.** green status. Focus/disabled states and recovery are clear; no clipped labels or overlapping text were found.
4. **Saved MP4 result (9.7–16.0 s)**: the saved MP4 artifact is played in a labeled evidence viewer: "Saved MP4 result — recording.mp4", H.264 · 480×320 · 20 frames · 2.0 s · 12.9 KB. Moving cyan/orange shapes and all five colored text lines are legible; the slight chroma softness is the recorded 4:2:0 residual. The viewer is not product UI; the MP4 being played is the artifact saved by the final tree's recorder engine.

## Inspection and boundaries

- Extracted frames at 1, 4, 6, 7.6, 8.4, 9.2, 11 and 14 s were inspected: [recorder-motion-configure.png](recorder-motion-configure.png), [recorder-motion-saved-settings.png](recorder-motion-saved-settings.png), [recorder-motion-result.png](recorder-motion-result.png). No visible defects required repair.
- The live Configure page was rendered by the final built Client bundle inside the web-dev host (actual React/DOM/CSS, not the mocked component tests). The saved MP4 result was produced on the same final tree by the recorder engine's WGC → FFmpeg → H.264 path from the disposable WinForms fixture; the live DSH Desktop preview capture path remains covered by the Windows acceptance test, because the live Desktop profile kept its older installed build and was not reloaded.
- The temporary development profile's frame rate was restored to 24 through the same UI after recording. `.tmp` helpers and the development profile are not part of the change; only this evidence is committed.
- The recorded MP4 is sanitized: no tokens, credentials, session text, terminal content or unrelated windows. It is attached to the implementation PR in task 4.7; a local path alone is not an attachment.
