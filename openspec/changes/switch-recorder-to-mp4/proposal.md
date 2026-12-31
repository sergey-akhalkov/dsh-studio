# Proposal

## Why

The Computer Use recorder already captures the DSH Desktop window losslessly into FFV1/Matroska, then spends the finalization stage turning it into a 256-color GIF with gifski. GIF is a poor delivery format for UI demonstrations: it has no interframe compression, forces a large file or a resolution drop, and the final artifact is commonly several megabytes for a few seconds of native window content. The owner confirmed MP4/H.264 as the primary format after an exploration benchmark: on three real DSH recordings, `libx264 -preset slow -crf 18` produced 0.34 MB / 1.03 MB / 0.09 MB against GIF's 2.30 MB / 5.08 MB / 0.67 MB (5–7.5× smaller) with no worse measured fidelity, and H.264 is supported by Edge, recommended by GitHub for uploaded video, and accepted by Telegram animations.

Two related facts make this the right time. First, the lossless master `capture.mkv` is currently published beside the GIF: six existing recording folders hold 302 MB of masters against 10 MB of GIFs, so small deliverable files alone do not fix disk growth. Second, the setup's delivery flow and Telegram bridge are written around GIF evidence, so switching only the recorder would leave the required evidence and sharing paths inconsistent.

## What Changes

- **Replace the final GIF encoder with an MP4/H.264 encoder.** Use the packaged FFmpeg `libx264` encoder (High profile, 8-bit `yuv420p`, configured 24 fps default, no audio, `+faststart`, `-preset slow -crf 18` as the first candidate) and keep the existing lossless WGC → FFV1/Matroska capture stage unchanged. A bounded candidate ladder raises CRF at the current resolution first (18, 20, 22 per size, then the existing 0.85/0.7/0.55/0.4/240 px floor) and preserves the timeline, dimensions constraints and 20,000,000-byte cap.
- **Validate every MP4 before publication** by decoding it with the packaged FFmpeg and checking one H.264 video stream, no audio stream, expected dimensions, frame rate, frame count/duration within one frame period, and the byte cap. Replace the GIF parser and GIF-header publish check.
- **Change the persisted artifact contract.** Save `recording.mp4` (`video/mp4`) and version-2 `recording.json`; replace GIF-specific fields (`imageBlocks`, `gifskiPath`, output `gif`) with MP4/H.264 equivalents; the tool returns the MP4 path and video metadata. This is a **BREAKING** change for callers that expect `recording.gif`, `image/gif`, GIF metadata fields or a tool `output.gif` key.
- **Delete the lossless master on successful save.** After the MP4 passes validation and metadata is written, remove `capture.mkv` before the atomic publish so a successful output directory contains only `recording.mp4` and `recording.json`. If removing the master fails, publication fails with the owned path reported and no successful artifact; existing old recordings are never modified.
- **Remove gifski from the packaged runtime.** Drop `gifski.exe.gz`, its license, provenance entry, config override and qualification; qualify the packaged FFmpeg for `gfxcapture`, `libx264` and the MP4 muxer. No new download or PATH dependency is introduced.
- **Update the in-plugin settings, tool/skill guidance, locale, package metadata and docs** from GIF to video/MP4. The existing fields (output mode, fixed dimensions, maximum weight, frame rate, maximum duration) and their defaults stay unchanged; no new user control is added.
- **Extend Telegram artifact sharing** so `telegram_send_file` sends GIFs and silent H.264 MP4 files as `sendAnimation` and all other files (including MP4 with audio or another codec) as documents; infer `video/mp4` for `.mp4` in the mesh connector; update artifact lists in the always-on guidance and working-principles fallback contract.
- **Replace the OpenSpec delivery flow's final GIF requirement with final motion evidence**: a sanitized single-play H.264 MP4 (or GIF only when the destination explicitly requires GIF) recorded on the final tree, inspected, and attached to the PR. Update the plugin-owned delivery guidance, rulebook text and their tests to use the same terms.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `computer-use-recording`: the recorder's output artifact, encoder/runtime contract, timing validation, size adaptation, metadata, cleanup and runtime qualification change from GIF/gifski to MP4/H.264 with master removal.
- `telegram-bridge`: `telegram_send_file` gains silent H.264 MP4 animation delivery, and the artifact prompt/fallback lists include video.
- `openspec-delivery-flow`: final serial-group and PR requirements replace GIF evidence with motion evidence (H.264 MP4, with GIF only where a destination requires it).

## Impact

- `packages/plugin-computer-use-recorder/**`: Host encoder/validation/runtime/storage/config/contracts, Client settings copy, skill asset, locale, package metadata, runtime assets/provenance, docs and all tests.
- `packages/plugin-telegram/**`: file-share tool, mesh connector MIME inference, Telegram client upload classification, guidance and tests.
- `packages/plugin-openspec/**` and `packages/plugin-working-principles/**`: delivery guidance, rulebook strings and fallback contract wording with their tests.
- `openspec/specs/{computer-use-recording,telegram-bridge,openspec-delivery-flow}/spec.md` delta requirements; root `README.md` recorder row.
- Generated `packages/*/lib/**` and setup-vendored copies are regenerated by `pnpm build`/`pnpm gen`; no hand edit.
- No DSH upstream change, new package dependency or network download. Existing saved GIF recordings stay readable and untouched; new recordings use `recording.mp4`. Final PR evidence uploads through the installed `gh --attach` video support; the delivery workflow still owns destination authorization.
