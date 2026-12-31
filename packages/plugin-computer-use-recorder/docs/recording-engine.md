# Recording engine

## Lifecycle

`computer_recording` is the only direct tool. Its operations are `start`, `status`, `stop` and `cancel`.

- `start` validates invocation ownership, effective limits, runtime assets and preview eligibility. It waits for a
  visible, chrome-free, unobscured, streaming preview, correlates the native DSH window, creates private staging and
  starts FFmpeg `gfxcapture`. Presentation cadence is recorded for status and metadata but never acts as a hard
  eligibility or finalization threshold.
  The recording becomes active only after FFmpeg reports its first encoded frame through `-progress pipe:1`.
- `status` reports availability and fresh eligible previews, or one owned recording's state and limits.
- `stop` is idempotent, ends capture at a configured frame boundary (default 24 fps), probes the staged Matroska duration, encodes MP4/H.264 candidates,
  validates the MP4 and atomically publishes the output directory.
- `cancel` stops capture, rejects late publication and removes unpublished owned staging. A saved artifact is never
  deleted by cancel.

The Host derives ownership from the invoking DSH agent/session. A recording ID is a reference, not bearer authority.
One unfinished recording is admitted per session and per renderer, with at most two per Host. Turn end, agent
disposal and plugin disposal cancel unfinished recordings.

## Capture and encoding

The capture command uses an explicit HWND and the filter chain:

`gfxcapture` → `hwdownload`/`bgra` → `fps=<frameRate>` → `crop` → `yuv444p` → FFV1/Matroska

It captures the whole DSH client area at its native physical pixel dimensions; the preview rectangle is used to locate
and validate that window, not to crop the recording. The real system cursor is excluded; DSH's rendered preview,
pointer and click overlays remain in the captured window pixels. Because chat and sidebars are part of the window,
keep secrets and unrelated private content out of view during a take. The capture command
sets `capture_border=0` so the client-area crop remains aligned, and `display_border=1` so the visible capture frame is
retained rather than silently suppressed. The configured
runtime is a pinned FFmpeg build with the `dup_frames` option, which keeps static windows flowing; a static recording
may therefore contain repeated frames representing the full logical duration.

On stop, the packaged FFmpeg encodes the complete stage directly to one silent H.264/AVC MP4:
`libx264 -preset slow -crf <18|20|22> -profile:v high -pix_fmt yuv420p`, explicit
`bt709` matrix/primaries with `iec61966-2-1` transfer and `tv` range, `setsar=1`, `-an`, `-movflags +faststart`,
the configured logical frame rate (default 24 fps), and no upscaling. Candidate
dimensions start at the effective output size: the native DSH window pixel dimensions by default, or the configured
fixed width×height. At each dimension the recorder tries CRF 18, 20 and 22 before moving to lower dimensions
0.85, 0.70, 0.55, 0.40 and a 240 px long-edge floor. Every candidate is measured against the effective byte cap
(default 20,000,000 bytes), checked as a complete MP4 with exactly one `avc1`/`avc3` video track, no audio track,
expected dimensions and duration, then decoded by the packaged FFmpeg with strict error detection (`-xerror`,
`-err_detect explode`) and checked for H.264 `yuv420p`, expected dimensions/fps, decoded frame count and duration
within one configured frame period. The first valid candidate is published; if none fits, `size_budget_unreachable`
is returned without a shortened or oversized file. The raw capture is never pre-resized; only the final MP4 is
adapted, starting at full target size and CRF 18.

Before encoding, one bounded FFmpeg `blackdetect` pass inspects the closed stage. A leading all-black startup span is
trimmed from the input and excluded from the expected duration; a stage that is black for its whole duration fails with
`capture_invalid`. The trim is passed to the encoder as an input seek, and metadata reports the resulting playback
duration.

## Limits

Defaults and ceilings are in `src/host/config.ts`: native window output by default (fixed mode 720×576 with
240–1440 even edges), no default duration cutoff, 20,000,000 output bytes, 24 fps default output (10–30 fps),
2 concurrent recordings, 1 GiB staging per recording, 8,294,400 capture pixels and 18 encode attempts. An optional
`maxDurationSeconds` setting takes a positive integer and is empty by default; clearing it removes the limit again.
A per-call `maxDurationSeconds` may set a limit when none is configured or lower a configured limit. FFmpeg receives
`-t` only when an explicit effective limit exists. A recording that hits any active bound fails; it is never reported
as a partial success.

## Plugin settings

The plugin detail page under **Settings → Plugins → Computer Use recorder** renders its own Configure form through
the `plugins.row.config` slot for both the setup row and the standalone row. Output-size mode, fixed width/height,
maximum weight, frame rate and optional maximum duration are volatile profile-row fields. Output-size mode defaults
to `native` (the DSH window's real pixel dimensions); `fixed` uses width and height, whose defaults are 720×576.
Other defaults are 20 MB (20,000,000 bytes), 24 fps and empty duration (no limit); width and height accept even
values 240–1440, weight accepts 0.1–20 MB, frame rate accepts 10–30 fps, and duration accepts a positive integer
number of seconds or empty. Clearing a saved duration unsets the row field. Saving applies the new values to
subsequent recordings without restarting DSH. The DSH preview keeps its own CSS size; only the final MP4 output is
sized by the mode/fixed dimensions.

## Storage and cleanup

Paths are resolved from the invoking workspace:

`.dsh/design/recordings/<id>/recording.mp4`

`.dsh/design/recordings/<id>/recording.json`

Staging uses a hidden sibling directory and an atomic no-replace rename. After the MP4 is validated and metadata is
written, the owned lossless `capture.mkv` is removed before publication; if that removal fails, publication fails
with the owned path reported and no successful artifact. The saved directory contains only the MP4 and metadata.
Path traversal, invalid recording IDs, collisions, unsafe symbolic links and missing workspace context are refused.
Metadata schema version 2 contains media/timing/cadence, `artifact: "recording.mp4"`, `mimeType: "video/mp4"`,
`codec: "h264"`, decoded frame count, adaptation attempts with CRF, runtime versions and
`captureMethod: "wgc-dsh-window"`, but no window titles, HWNDs, session text, action arguments, credentials or
absolute machine paths. Old recording directories are never modified. Cleanup only touches verified owned staging
under the workspace.

## Failure model

Readiness failures (`runtime_unavailable`, `preview_unavailable`, `window_mapping_unavailable`,
`unsupported_platform`, `capture_timeout`) happen before demonstration actions. Active failures (`preview_changed`,
`geometry_changed`, `capture_failed`, `duration_limit` when an explicit limit is exceeded) stop capture and discard unpublished media. Low presented
cadence or presentation gaps never fail an admitted recording or its finalization.
Publication failures (`size_budget_unreachable`, `encoding_timeout`, `invalid_mp4`, `master_cleanup_failed`,
`output_collision`) return no successful artifact.

## Verification status

The Host lifecycle, MP4 parser and decoder validation, CRF-first candidate ladder, master deletion, storage and
packaged runtime resolution have unit coverage. The opt-in Windows acceptance test exercises the packaged FFmpeg
against a disposable sanitized window with colored text on light/dark panels and colored shapes, captures through
WGC, encodes to a silent H.264 MP4, validates its structure/decode, removes the owned lossless master, publishes
`recording.mp4` + schema-2 metadata, and records/compares 1:1 frame crops for legibility and color appearance.
Live DSH Desktop capture and delivery to GitHub/Telegram remain acceptance checks for the change that introduced
MP4 output; see `openspec/changes/switch-recorder-to-mp4/reviews/ui/recorder-mp4-acceptance.md`.
