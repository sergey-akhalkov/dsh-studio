# Recorder MP4 Windows acceptance

- **Commit under test**: `1fc573f63ced7b5c9ff822ca89ce77dbcb446326` (recorder repair source, rebuilt `lib` and vendored setup)
- **Date**: 2026-12-31
- **Environment**: Windows x64, Intel Core i9-12900K (24 logical threads), packaged FFmpeg `2026-12-24-git-2e805fa820-essentials_build-www.gyan.dev`, `@dsh-studio/plugin-computer-use-recorder` `11.1.0-rc.3` source tree
- **Command**: `DSH_SKIP_UPDATE=1 DSH_RECORDER_ACCEPTANCE=1 DSH_RECORDER_ACCEPTANCE_EVIDENCE=<reviews/ui> pnpm exec vitest run packages/plugin-computer-use-recorder/test/windows-acceptance.test.ts --retry=0`
- **Result**: `Test Files 1 passed (1)`, `Tests 2 passed (2)` (invalid HWND refused without fallback; disposable WGC capture through packaged FFmpeg to MP4 passed).

## Observed output

The disposable WinForms fixture drew small saturated blue, red and green text on a light panel, white and yellow text on a dark panel, and moving cyan/orange shapes. The test captured it with Windows Graphics Capture (480×320 client, 10 fps, 2 seconds), encoded from the lossless FFV1/Matroska stage to a silent High-profile H.264 `yuv420p` MP4 at CRF 18 with slow preset, validated structure and strict FFmpeg decode, wrote schema-2 metadata, removed the owned `capture.mkv`, and published a directory containing only `recording.mp4` and `recording.json`.

- **MP4**: 12,117 bytes, 480×320, 10 fps, 20 decoded frames, 2000 ms duration (expected 2000 ms, within one 100 ms frame period), no audio, `avc1`/`avc3` H.264 video track.
- **Stage-vs-MP4 SSIM**: 0.998205 over the whole clip.
- **1:1 crops**: [recorder-acceptance-stage.png](recorder-acceptance-stage.png) and [recorder-acceptance-mp4.png](recorder-acceptance-mp4.png), extracted at 0.5 s from the lossless stage and the published MP4 respectively; [recorder-acceptance.json](recorder-acceptance.json) records the numbers.
- **Legibility**: all five colored text lines remain legible at 1:1 in the MP4 crop, with no missing glyphs or swapped colors.
- **Color appearance**: no unexplained color shift versus the lossless stage; the MP4 shows only slight compression/chroma smoothing at colored glyph edges, consistent with 8-bit 4:2:0 H.264 and recorded here as the expected residual softness.
- **Corrupted payload**: a structurally valid copy of the MP4 with overwritten `mdat` NAL bytes was rejected by the real packaged FFmpeg strict decode (`-xerror -err_detect explode`), so no damaged candidate can be published or trigger master deletion.
- **Master removal**: the staged `capture.mkv` was absent before publication and the final directory listing was exactly `recording.json`, `recording.mp4`; no gifski runtime was required or qualified.
