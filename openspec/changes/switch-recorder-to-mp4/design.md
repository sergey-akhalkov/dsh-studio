# Design

## Context

See `proposal.md` for the motivation and the exploration measurements. This design targets repository commit `08e8c3d22718dd2eed9c7ee79c5109862274e52e` and `@dsh-studio/plugin-computer-use-recorder` version `11.1.0-alpha.2`.

- Capture is already lossless: `buildCaptureArgs` in `packages/plugin-computer-use-recorder/src/host/media.ts` produces `gfxcapture → FFV1/Matroska (yuv444p)` and is unchanged. The final stage is the only format boundary.
- The packaged FFmpeg `2026-12-24-git-2e805fa820-essentials_build-www.gyan.dev` was verified to expose `libx264`, `libx264rgb`, `libx265`, `libaom-av1`, `libvpx-vp9`, `libwebp_anim`, the `mp4` muxer and the `null` output; it has no `libsvtav1` and no separate `ffprobe` binary. `gifski 1.34.0` is the only other packaged media runtime.
- The existing finalization contract (`NativeEncoder.encode`, `EncodeRequest`, `EncodeResult`, `RecordingMetadata`, `RecordingPaths`) and tests are GIF-specific: `buildGifskiArgs`, `parseGif`, `imageBlocks`, `recording.gif`, `image/gif`, `gifskiPath`, `DSH_RECORDER_GIFSKI`.
- `RecordingManager.#finalize` writes the encoded file and `recording.json` into the hidden staging directory, then `publishRecording` renames the whole directory. Because the staging directory still contains `capture.mkv`, the saved directory currently retains the lossless master. `openspec/specs/computer-use-recording/spec.md` names only GIF and JSON as output.
- Telegram's `telegram-client.ts` currently sends only GIF files through `sendAnimation` and everything else through `sendDocument`; the mesh connector infers `image/gif` only for `.gif`. `specs/telegram-bridge` and `specs/openspec-delivery-flow` still describe GIF artifacts and GIF evidence.
- The delivered `answer-me-with-html` image component accepts still images and GIF/WebP/AVIF, not MP4; this does not constrain the recorder artifact and this plan does not change that renderer.

## Goals / Non-Goals

**Goals:**

- Make MP4/H.264 the single new-recording artifact with the owner-selected `libx264 -preset slow -crf 18` starting point, High profile, 8-bit `yuv420p`, configured fps, no audio and `+faststart`.
- Preserve the already validated capture, preview, ownership, bounded-resource and cancellation behavior; adapt only the final encoding, validation, publication, metadata and artifact wording.
- Keep the output-size cap and timeline guarantees while preferring CRF increases over resolution loss.
- Publish only `recording.mp4` and `recording.json` on success, including removing the lossless master before the atomic save.
- Deliver MP4 files through Telegram as animations only when they are silent H.264; send all other files as documents.
- Make the OpenSpec delivery flow and its guidance use motion evidence (H.264 MP4, GIF only where a destination explicitly requires GIF).

**Non-Goals:**

- No AV1, HEVC, VP9 or WebP encoder option, format setting or conversion service; AV1 remains a possible future change.
- No change to capture dimensions, preview configuration, defaults (native size, 24 fps, 20,000,000 bytes, duration unset), concurrency, max attempts or timeout values.
- No edit to existing saved GIF recordings, no migration of old files, and no new upload action in the recorder.
- No UI layout, control or journey redesign. The Configure page keeps its fields and behavior; only its GIF wording and output note change (terminology-only polish of the existing page, so no new journey variants or prototypes are required).
- No change to the Telegram inbound media path, the answer-page renderer or GitHub upload authorization.

## Decisions

### D1 — Output and codec parameters

Use one MP4 file per take: ISO BMFF with one H.264/AVC video stream, no audio, High profile, 8-bit 4:2:0 (`yuv420p`), the configured logical frame rate (default 24 fps), and `+faststart`. Start with `-preset slow -crf 18`. x264's default keyframe interval (about 10 s at 24 fps) is kept; a 2-second GOP improves seeking but was not benchmarked and would grow files, while the primary goal is minimum size. `setsar=1` is required after scaling: a direct stage test showed FFmpeg otherwise preserves DAR by writing `SAR 1390:1391` for the 1718×1391→1718×1390 scale. The encode explicitly tags `bt709` matrix/primaries, `iec61966-2-1` transfer and `tv` range, matching the packaged stage metadata (`tv, unknown/bt709/iec61966-2-1`). A direct stage encode with those tags and `setsar=1` produced a 327,401-byte 1718×1390 file with `SAR 1:1` and 9.50 s; color fidelity and colored-text readability are verified by the acceptance check in task 1.6 rather than inferred from the tag alone.

The final command takes the lossless stage directly (no Y4M pipe or second encoder): `-ss <trimStartMs/1000>` when trimming, `-i capture.mkv`, `-vf "fps=<fps>,scale=<w>:<h>:flags=lanczos,format=yuv420p,setsar=1"`, `-c:v libx264`, `-preset slow`, `-crf <18|20|22>`, `-profile:v high`, `-pix_fmt yuv420p`, `-color_primaries bt709`, `-color_trc iec61966-2-1`, `-colorspace bt709`, `-color_range tv`, `-an`, `-movflags +faststart`, `-r <fps>`, output `recording.mp4`. The existing `-t`/duration handling remains in the capture stage; finalization receives the complete stage.

Why not other codecs: AV1 (libaom) was smaller in the exploration (0.25–0.34 MB) but took 6–18 s, is absent from Telegram animation support and has weaker Windows/GitHub guarantees; HEVC, VP9 and animated WebP were larger or less compatible in the same measurements; animated AVIF had a 1 fps stream from this FFmpeg and narrow support. GIF is retained only as an unsupported legacy output; no new GIF path is added.

### D2 — Candidate ladder and quality floor

Keep the existing geometric ladder (`1, 0.85, 0.7, 0.55, 0.4` of the effective output and the 240-pixel long-edge floor, deduplicated, even edges) and the existing `maxEncodeAttempts` (default 18). At each dimension try CRF 18, 20 and 22 in that order; only after all three qualities at the full size fail the byte cap move to the next smaller dimension. Every candidate comes from the complete stage with the same `trimStartMs`, fps and timeline. The first candidate that passes the byte cap, structural check and decode/timing check is accepted; if none passes, report `size_budget_unreachable` without saving. A failed candidate is removed from staging before the next one.

### D3 — Result validation without ffprobe

The pinned FFmpeg has no `ffprobe`, and the existing encoder already validates candidates internally. Replace the GIF-specific parser with two checks:

1. A small dependency-free MP4 box walk finds `ftyp`, `moov`, exactly one video track with an `avc1`/`avc3` sample entry, no audio (`soun`) track, expected `tkhd` width/height and `mvhd` duration, and rejects truncated or non-MP4 files. This is a structural check comparable to the existing `parseGif`.
2. A bounded FFmpeg decode pass (`-hide_banner -nostats -progress pipe:1 -xerror -err_detect explode -i <candidate> -map 0:v:0 -f null -`) verifies the file actually decodes, reports the decoded frame count and duration, and rejects a file whose duration differs from the admitted stage interval by more than one configured frame period, whose decoded frame count differs from the expected logical frame count by more than one frame, or whose decoded frames are missing. The stream list is also checked for exactly one H.264 video stream (`Video: h264`, `yuv420p`, expected dimensions) and no audio. `-xerror` makes any decoder error fatal and `-err_detect explode` makes bitstream corruption fatal; the pass additionally rejects any decoder diagnostic containing error, corrupt, invalid or truncated wording. A candidate whose MP4 boxes are structurally valid but whose H.264 payload is damaged MUST be rejected, never published, and MUST not trigger deletion of the lossless master.

Both checks run on each candidate before it can be accepted; byte size is measured with `stat`. Existing timeout/deadline bounds apply to the decode pass. The validation failures stay candidate-rejected, leading to the next candidate or `size_budget_unreachable`, and never publish a file.

### D4 — Output contract and metadata version 2

`RecordingPaths` exposes `video` (staging `recording.mp4`), metadata `recording.json`, and the final directory; `RecordingMetadata.schemaVersion` becomes `2` with `artifact: 'recording.mp4'`, `mimeType: 'video/mp4'`, `codec: 'h264'`, width, height, fps, logicalFrames, `frames` (decoded frame count), durationMs, bytes, maxOutputBytes, source dimensions, adaptation attempts `{width, height, crf, bytes?, accepted}`, cadence, completionReason, pluginVersion and dshVersion. `imageBlocks` and `gifskiPath` are removed. The tool result output uses `video` instead of `gif`, with bytes, dimensions, duration, frames and attempts. `parseRecorderArgs` and tool arguments stay unchanged; callers read `output.video` and `metadata.artifact`. This is intentionally breaking for a GIF-expecting caller; no other in-repo consumer reads the old field, and old files remain intact.

### D5 — Master removal and publication order

After the accepted MP4 is validated and `recording.json` is written into staging, the owned `capture.mkv` is deleted (`unlink` of the exact stage path), and only then does `publishRecording` perform the no-overwrite atomic directory rename. If `unlink` fails, finalization fails with an error naming the owned path; `#fail`/staging cleanup remains the only cleanup path and no successful artifact is reported. Publication checks the MP4 `ftyp`/presence and metadata presence; it does not delete or scan unrelated paths. Old recording directories are not touched. Staging recovery keeps its owner-marker behavior and now applies to interrupted staging that may still contain `capture.mkv`.

### D6 — Runtime and configuration

Remove `gifski.exe.gz`, `GIFSKI-LICENSE.txt`, the gifski entry in `runtime.provenance.json`, the `gifskiPath` config field, the `DSH_RECORDER_GIFSKI` override and the `gifski` field of `RuntimePaths`. `PackagedRuntimeProvider` materializes and verifies only FFmpeg. `qualifyRuntime` keeps the `gfxcapture` check and additionally qualifies `libx264` and the `mp4` muxer from the packaged FFmpeg; a missing capability reports `runtime_unavailable` without GIF fallback. `runtime/README.md` drops gifski/AGPL text. The FFmpeg asset and its pinned hashes are unchanged; removing gifski removes about 0.68 MB from the package and eliminates the AGPL runtime obligation. No setup defaults change; profiles that explicitly set the removed `gifskiPath` must drop that override (no shipped default sets it).

### D7 — Telegram artifact classification

`packages/plugin-telegram/src/host/telegram-client.ts` classifies a file as an animation when it is a GIF or a silent H.264 MP4: a small MP4 box inspection in the Telegram plugin checks an MP4 `ftyp`, an `avc1`/`avc3` video sample entry and no audio (`soun`) track. Other MP4s (audio present, HEVC/AV1/other video codecs, malformed) are sent as documents. GIF behavior is unchanged. The mesh connector infers `video/mp4` for `.mp4` names (and keeps `image/gif` for `.gif`) so the Hub receives the type; the Hub still passes the bytes to `sendFile`, which does the content check. The tool description, `guidance.ts`, `packages/plugin-working-principles/assets/working-principles/contract.md` and `telegram-bridge` spec add videos to the artifact list; the always-on prompt must remain at most 600 UTF-8 bytes (the test will fail if adding "videos" exceeds it, so wording is kept compact). No inbound Telegram media behavior changes.

### D8 — OpenSpec delivery evidence wording

Replace the `Final GIF evidence` requirement with `Final motion evidence` (delta spec), and update the plugin-owned delivery guidance (`packages/plugin-openspec/assets/guidance/delivery-guidance.md`), rulebook strings (`src/host/rulebook.ts`) and their tests to say motion evidence / H.264 MP4, while allowing GIF only where a destination explicitly requires it. The wording covers task ordering, stale-review rules, the first-time-user audit and PR attachment; a local path is still not an attachment. The upstream cached OpenSpec skill files are not edited. The main spec's Purpose lines still mention GIF evidence and will be updated during the separate sync/archive step after this implementation, not by this change's code PR.

### D9 — Settings, skill and docs

Keep the Configure page fields, validation, volatile persistence and defaults. Update EN/RU labels, hints, errors and note from GIF to video/MP4 (`src/client/index.tsx`), locale metadata, tool description, the lazy `computer-use-recording` skill, package description, `README.md` recorder row, `docs/recording-engine.md` and `docs/workflow.md`. The UI change is copy-only; the existing journey remains: open Plugins → Computer Use recorder, read the existing fields, save, record, inspect the MP4. Tests assert the new wording and the unchanged defaults/validation.

## Risks / Trade-offs

- **4:2:0 chroma detail**: H.264 High `yuv420p` loses spatial chroma resolution; tiny saturated colored text may look softer. Mitigation: keep the lossless capture stage until validation; task 1.6 requires the disposable Windows acceptance fixture to draw small saturated colored text on light and dark panels plus colored shapes, to inspect a 1:1 frame crop from the MP4 next to the same lossless-stage frame, and to record the result under `openspec/changes/switch-recorder-to-mp4/reviews/ui/recorder-mp4-acceptance.md`. Acceptance requires colored text to remain legible at 1:1 and the color appearance to match the reference with no unexplained shift; residual softness attributable to 4:2:0 is recorded, and the limitation is stated in `SKILL.md` in task 1.5. Do not offer 4:4:4 as a compatible default (it would lose browser/Telegram compatibility). If live acceptance shows unreadable colored text or an unexplained color shift, return to design rather than silently switching pixel format.
- **Color interpretation**: the stage is tagged `tv, unknown/bt709/iec61966-2-1`. The encoder emits explicit BT.709 matrix/primaries with sRGB transfer and limited range. The acceptance comparison in task 1.6 uses the same colored fixture from the lossless stage and the MP4; if it shows a shift beyond the recorded 4:2:0 softness, normalize the conversion explicitly and return to design before accepting the encode.
- **Encode time**: slow CRF 18 is fast on the exploration i9-12900K (1.1 s for 9.5 s native from the real stage; 1.4–3.3 s for the GIF-derived clips) but weaker PCs, 4K and long high-motion recordings may approach `finalizationTimeoutMs` (120 s). Mitigation: keep the bounded candidate ladder and deadline; fail with `encoding_timeout` without partial output; do not lower configured fps. A preset fallback is not added in this change.
- **MP4 validation complexity**: no ffprobe; the box walk plus FFmpeg decode pass must reject truncated, audio-bearing, wrong-codec and wrong-timing files. Mitigation: unit fixtures for each failure, real packaged acceptance via the Windows disposable-window test, and byte-cap boundary tests.
- **Telegram classification**: a malformed or mislabeled `.mp4` must not be sent through `sendAnimation`. Mitigation: content inspection in `telegram-client.ts`, document fallback, tests for H.264 without audio, H.264 with audio, HEVC/other and non-MP4. The classification parser must bound work on untrusted local bytes and must not read beyond the declared file.
- **Master deletion failure**: removing `capture.mkv` can fail on a locked file; publication then fails with its owned path and no success. Tests must cover this path. Old recordings are untouched.
- **Shared/generated drift**: removing files and changing copied assets affects `packages/plugin-computer-use-recorder/lib/**`, `packages/setup/node_modules/@dsh-studio/**` and runtime provenance. The vendor generator copies the already-built `lib/**`, so the serial tail runs `pnpm build`, then `pnpm gen`, then `pnpm gen:check` and `pnpm validate:repo`; a preliminary `pnpm gen` must be repeated after the build. No hand edits of generated files.
- **Concurrent changes and scope**: other active changes may modify shared docs or generated files; implementation runs in a fresh worktree from current `origin/main`, and the PR is plan-only. No change to DSH upstream or the answer-page renderer.

## Migration Plan

1. Land the plan only (this change folder, delta specs, design, tasks and spec-review record); no code is edited during Propose.
2. Implement in the recorder lane first (MP4 encode, validation, metadata, master deletion, runtime/config), then the Telegram lane and the OpenSpec/working-principles wording lane in parallel where paths are disjoint. The final serial group regenerates built/vendored output, runs the full gate, conformance and independent integration review, records final motion evidence, and opens the implementation PR.
3. Existing `.dsh/design/recordings/*` stay as found (GIF + JSON + old masters). New takes write `recording.mp4` + version-2 `recording.json` and no `capture.mkv`. Callers switch from `output.gif` to `output.video`; a profile with a `gifskiPath` override removes it.
4. After the owner merges the implementation PR and the release checks pass, the separate sync/archive step applies the delta specs, updates the two Purpose lines that still say GIF evidence, and archives the change.
