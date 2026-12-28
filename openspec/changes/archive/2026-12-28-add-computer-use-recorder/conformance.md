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
- FFmpeg `gfxcapture` command with explicit HWND, cursor exclusion, full matched DSH client-area capture at
  native physical pixels, configured-fps FFV1/Matroska staging (default 24 fps, range 10–30) and GIF output mode
  `native` by default or fixed width×height (fallback 720×576, editable even 240–1440); packaged FFmpeg
  (including `dup_frames`) and gifski 1.34.0; runtime qualification and verified unpacked cache.
- gifski candidate ladder, exact 20,000,000-byte admission, GIF structure/timing validation, coalesced
  static playback, no-fit cleanup and `recording.gif`/`recording.json` atomic publication.
- Native in-plugin Configure settings page (registration for setup and standalone rows, en/ru labels,
  output-size mode native/fixed, fixed width/height, weight, frame-rate and duration fields, validation,
  Save/Discard and changed-only set/unset profile mutations) with volatile Host Config schema and per-recording
  config snapshots. `outputSizeMode` defaults to `native` (real DSH window pixels); `maxDurationSeconds` defaults
  to unset (no duration limit), is a positive integer when set, and clearing it restores no limit.
- Setup defaults (`app-cast.frameRate: 30`, recorder `outputSizeMode: native`, fixed fallback `outputWidth: 720`, `outputHeight: 576`,
  `maxOutputBytes: 20000000`, `frameRate: 24`, no `maxDurationSeconds` and complete limits), generated setup files,
  README/plugin/install documentation, runtime provenance/license files and unit/fixture coverage.

## Checks run in this worktree

- Narrow recorder suite: 12 test files, 67 tests passing at the time of the latest recorded run (including native
  full-window capture, fixed-mode output, odd native edge rounding, no default duration cutoff, explicit per-call
  duration when unset, configured duration and lower per-call limit).
- `tsc -p tsconfig.check.json --noEmit`, `node scripts/build.ts`, `node scripts/generate.ts`,
  `node scripts/generate.ts --check`, `node scripts/validate-repo.ts`.
- `validate:composition`, `dogfood` and `validate:installer` passed on the stabilized release tree for
  `v11.0.0-rc58`; CI `versions`, `validate`, `gate`, `publish`, `release` and `close-issues` jobs passed,
  and tag `v11.0.0-rc58`, its GitHub Release and the Pages market index were verified. Earlier rc54/rc56
  also had green validators and CI.
- Disposable WinForms window checks: real `gfxcapture` + FFV1 capture, packaged gifski finalization, and
  moving/static 2 s GIF outputs. Real `NativeEncoder` check on a 24 fps synthetic stage produced 720×576,
  48 image blocks, 2000 ms, 1,843,088 bytes at quality 100 (accepted first attempt). These are not
  DSH-preview acceptance.
- Native readability experiment on the live DSH window (`hwnd 27002852`, client 1718×1391): real packaged
  `gfxcapture` + FFV1 capture of the full window produced an 18.8 MB three-second stage; packaged gifski encoded
  it at 1718×1390, 24 fps, 3000 ms, 71 image blocks, 1,139,276 bytes, quality 100 accepted first attempt. An
  extracted 1718×1390 PNG showed the DSH session text, sidebar, preview and pointer legibly. This was a direct
  runtime experiment, followed by the release/live verification below.

## Historical live DSH Desktop acceptance (2026-12-27, rc54)

- Environment: Windows 11 Pro 10.0.26300, AMD64; DSH Desktop 0.4.0-rc.1; setup and recorder plugin
  `11.0.0-rc54` installed in the live profile via `plugin_manager` without restart; packaged FFmpeg
  `2026-12-24-git-2e805fa820-essentials_build-www.gyan.dev` and gifski `1.34.0`.
- Live fixes found during acceptance: the preview report route used a non-existent
  `connection.requestRejection` method and now uses the web server's required authentication; the
  presentation sample window retained less than its required two-second preflight span; cadence
  thresholds were removed from eligibility, rolling checks and finalization at the owner's direction so
  DSH renderer dips never destroy a take. At the time of this take the then-default output cadence was 25 fps
  with setup `app-cast` at 30 fps; current defaults are 24 fps, 720×576 and no duration cutoff.
- Successful take `81d6c936-3a83-437b-a59c-15afbe0c72d7`: `computer_recording` started, a sanitized
  animated WinForms fixture was driven with a single click, double-click, drag and wheel scroll, and stop
  saved `recording.gif` and `recording.json` locally. The fixed preview crop was the default 360x252 CSS
  pixels with device pixel ratio 1; no DSH chat content was included.
- Decoded GIF evidence: 360x252, 19,600 ms, 25 fps logical timeline (490 logical frames), 425 image
  blocks with durations that are multiples of 40 ms, 342,759 bytes, adaptation quality 100 accepted on
  the first attempt. The frames show the blue pointer moving, click/double-click press feedback, a yellow
  drag rectangle, wheel feedback, the scrolled list, and changed interaction counters (clicks 3→6,
  double-clicks 1→2, drags 1→2, wheel events 0→1, scroll offset 0→120).
- Measured live cadence during the take dipped to 21.77 fps minimum with a maximum 236.1 ms gap; the take
  was retained and encoded at 25 fps as required by the revised requirement. The preview was at its
  default 360 px width rather than the recommended enlarged 720 px size.
- Preview report route authentication and live report ingestion were confirmed on the invoking session;
  no recording-consent dialog was shown.

## Historical rc56 preview-crop acceptance (2026-12-27)

The following rc56 takes were recorded before the native-window change. Their 720×576 GIFs were upscaled from the
360 px preview and were not readable enough; the current capture path supersedes them.

- Environment: Windows 11 Pro 10.0.26300, AMD64; DSH Desktop 0.4.0-rc.1; setup and recorder plugin
  `11.0.0-rc56` installed in the live profile via `plugin_manager` from release commit `0abbe46b9` without
  restart; packaged FFmpeg and gifski `1.34.0`.
- Opened Settings → Plugins → Computer Use recorder in the live app. The Configure page showed width `720`,
  height `576`, weight `20`, frame rate `24` and max duration empty, with the hint that empty means no limit.
- Saved max duration `45` from that page. The profile row received `maxDurationSeconds: 45` and
  `computer_recording status` returned `limits.maxDurationSeconds: 45`. The next take
  (`dfe3efb9-eca8-4dd6-82d6-0a64f3a21139`, request `rc56-live-duration-45-20261227`) started with that limit and
  stopped normally before it was reached: `720×576`, `24 fps`, `7920 ms`, 177 image blocks, `677,203` bytes,
  quality 100 accepted first. Metadata reported 190 logical frames, `completionReason: "stopped"` and
  `pluginVersion: "11.0.0-rc56"`.
- Cleared the max duration field and saved. The profile override was removed, `computer_recording status` then
  returned only `maxOutputBytes: 20000000` without a duration limit, and the next take
  (`21956e2c-b49d-46b1-9d1d-74daa07d33d2`, request `rc56-live-default-20261227`) recorded with no duration cap:
  `720×576`, `24 fps`, `14040 ms`, 326 image blocks, `1,151,330` bytes, quality 100 accepted first. Metadata
  reported 337 logical frames and `completionReason: "stopped"`.
- Independent Pillow decoding of both GIFs matched the reported dimensions, block counts and total durations.
  The 24 fps delays alternate mostly between 40 and 50 ms with longer coalesced holds for unchanged content.
  Four sampled frames from the default take show the blue DSH pointer at different positions while the chat
  updates; the preview remained at its own `360×291.34375` CSS pixels and was not resized by the 720×576 output.
  Measured presentation cadence dipped to 22.45 fps (first take) and 19.93 fps (second take) with gaps up to
  380.2 ms; both takes were retained without a cadence gate.
- Both takes were saved in the DSH workspace under `.dsh/design/recordings/<id>/recording.gif` and
  `recording.json`; the public links are local evidence only and do not authorize publication.

## Live native-window DSH acceptance (2026-12-27, rc58)

- Environment: Windows 11 Pro 10.0.26300, AMD64; DSH Desktop 0.4.0-rc.1; setup and recorder plugin
  `11.0.0-rc58` installed in the live profile via `plugin_manager` from release commit `0d54a8495` without
  restart; packaged FFmpeg and gifski `1.34.0`.
- The live Configure page showed **Output size: Window size (native)** with fixed width `720` and height
  `576` disabled/fallback, weight `20`, frame rate `24`, max duration empty. Selecting **Specify resolution**
  enabled width/height; saving wrote `outputSizeMode: fixed` with `720×576` and the next take
  (`0d415703-b027-4b64-961e-58de103770a1`, request `rc58-fixed-720-20261227`) saved `720×576`, 24 fps,
  8460 ms, 200 image blocks, 669,668 bytes, quality 100 first, with metadata `sourceWidth: 1718`,
  `sourceHeight: 1391` and `captureMethod: "wgc-dsh-window"`. Clearing the override back to native removed the
  recorder row from the profile patch, restoring setup defaults.
- Default native take (`908e42b0-5cb0-447a-88b8-b48f2afca0f1`, request `rc58-native-readable-20261227`)
  saved `recording.gif` at **1718×1390**, 24 fps, 9500 ms, 228 image blocks, **2,295,987 bytes**, quality 100
  accepted first attempt. Metadata reported `sourceWidth: 1718`, `sourceHeight: 1391`, 228 logical frames,
  `maxOutputBytes: 20000000`, `pluginVersion: "11.0.0-rc58"` and measured cadence 23.97 fps with a 180.4 ms
  max gap; the take was retained.
- Visually inspecting the saved native GIF at its saved size shows readable DSH content: chat message text in
  the main pane, session labels in the left sidebar, and the preview panel are legible. Independent Pillow
  decoding confirmed `(1718, 1390)`, 228 frames, 9500 ms for the native GIF and `(720, 576)`, 200 frames,
  8460 ms for the fixed take. The native GIF was not upscaled from the 360 px preview. The whole DSH window is
  recorded, so chat/sidebar privacy guidance is documented and the skill requires keeping secrets out of view.

## Runtime licensing and provenance verification (2026-12-28)

- Windows 11 Pro 10.0.26300 AMD64, display 96 DPI (100% scaling). The packaged runtime assets were
  hash-verified against `runtime.provenance.json`: `ffmpeg.exe.gz` `fe0bc3bc…d387f2ea` /
  `ffmpeg.exe` `e1a5185e…187e12` (113,938,432 bytes) and `gifski.exe.gz` `ccaf247c…3ba5b517` /
  `gifski.exe` `9da8553c…76295` (1,362,432 bytes).
- The extracted FFmpeg reports `2026-12-24-git-2e805fa820-essentials_build-www.gyan.dev` with
  configuration `--enable-gpl --enable-version3` (GPL-3.0-or-later); its exact build configuration
  is committed as `runtime/win32-x64/FFMPEG-BUILD-CONFIG.txt`. gifski reports `1.34.0`
  (AGPL-3.0-or-later).
- `runtime/README.md` documents both license texts, pinned digests, upstream corresponding source
  locations, and the redistribution obligations for both runtimes. The plugin's own MIT license
  does not replace those runtime licenses.

## Windows native acceptance fixture and failure path (2026-12-28)

- `DSH_RECORDER_ACCEPTANCE=1 pnpm exec vitest run packages/plugin-computer-use-recorder/test/windows-acceptance.test.ts --retry=0`
  passed (2 tests, 4.3 s).
- The packaged runtime qualification passed with the real `ffmpeg.exe` and `gifski.exe`. A
  disposable sanitized WinForms fixture (480×320 client, fixed tool window, moving shapes) was
  captured through real WGC at 10 fps for 2 s: FFmpeg reported first-frame progress and
  `progress=end`, the command carried `capture_cursor=0`, `capture_border=0`, `display_border=1`,
  the private FFV1/Matroska stage was non-empty and non-black (duration ≥1.5 s), and packaged
  gifski produced a complete non-looping GIF of the captured client dimensions through
  `NativeEncoder`.
- An invalid HWND capture target made real FFmpeg fail with `Failed to setup graphics capture`,
  non-zero exit, no encoded frame, a zero-byte stage and no GIF; no screenshot, monitor or
  alternate-source fallback exists.

## Authenticated transport and multi-session verification (2026-12-28)

- `pnpm exec vitest run packages/plugin-computer-use-recorder/test/transport-integration.test.ts --retry=0`
  passed against the real `@deepseek-ai/dsh-host-webserver`: the plugin registered the exact
  report route with `auth: 'required'`; an unauthenticated POST returned 401, malformed JSON
  returned 400, authorized reports from two sessions/renderers returned 204, GET returned 405,
  and the `computer_recording` status tool for `session-1` returned only `preview-1` (no
  `session-2` disclosure).
- `locator.test.ts` exercised the packaged read-only Windows locator on this host and returned
  bounded identity/client-geometry records, including the visible DSH Desktop window. The
  multi-session fixture suite maps two DSH windows by screen position, isolates concurrent
  recordings, denies foreign recording IDs, fails an active recording when the displayed session
  switches away, cancels/replaces without stale publication, and preserves saved/foreign data
  (`recorder-core.test.ts`, `storage.test.ts`, `process.test.ts`).
- Narrow suites on 2026-12-28: `recorder-core.test.ts` 34/34 passed, `runtime.test.ts` 5/5
  passed, `transport-integration.test.ts` 1/1 passed, and the opt-in Windows acceptance suite
  2/2 passed with `--retry=0`.

## Acceptance matrix snapshot

| Area                   | Observed result and evidence                                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Availability           | Status reports platform, runtime reason and eligible session previews; live tool use and fixture availability tests (`plugin-entry.test.ts`, `recorder-core.test.ts`).                                                                              |
| Settings               | Live rc56/rc58 Configure page showed native/fixed mode, 720×576 fallback, 20 MB, 24 fps and empty duration; saving/clearing applied to the next take (`settings-ui.test.ts`, historical sections above).                                             |
| Start/stop             | Live rc54/rc56/rc58 takes saved `recording.gif` + `recording.json`; real disposable-window WGC capture + packaged GIF encode passed in `windows-acceptance.test.ts`.                                                                                 |
| Pointer/click feedback | The independently decoded `81d6c936…` GIF (360×252, 425 blocks, 19,600 ms) shows the blue pointer, press feedback and changed click/double-click/drag/wheel counters; Pillow decoding on 2026-12-28 matched all metadata durations/sizes.             |
| Reduced motion         | Capture records the DSH window pixels without reconstructing cues; static/reduced-motion holds are preserved through GIF coalescing (`media-encoder.test.ts` coalesced-static case).                                                                  |
| Static window          | A static stage is coalesced into one image covering the full logical duration (`media-encoder.test.ts`); real capture stages are checked for leading/all-black frames (`inspectStage`).                                                              |
| Cadence                | Live metadata retained takes with presented cadence 17.19–23.97 fps and max gaps 180–380 ms; low cadence/gaps never reject or abort (`recorder-core.test.ts`).                                                                                       |
| Window/DPI             | Native client-area capture on the 96 DPI host: live source 1718×1391 → GIF 1718×1390, and fixed mode 1718×1391 → 720×576; DPR=2 mapping covered by fixture (`recorder-core.test.ts`). Interactive 125/150/200% variants were not run (see limits). |
| Geometry loss          | Preview visibility/geometry/window/display-scale loss and session switch fail without publishing (`recorder-core.test.ts`).                                                                                                                          |
| Limits                 | No default duration cutoff; explicit duration/byte limits reject before capture; adaptation ladder and exact 20,000,000-byte/no-fit boundaries covered by tests and live rc56/rc58 takes.                                                           |
| Native readability     | Live rc58 native 1718×1390 GIF inspected at saved size: DSH chat, sidebar and preview text legible; OneDev live take 1710×1390 also decoded.                                                                                                         |
| Cancellation           | Cancel during encoding, plugin disposal/replacement and process-tree cleanup prevent late publication and preserve saved/foreign data (`recorder-core.test.ts`, `process.test.ts`, `storage.test.ts`).                                              |
| Isolation              | Real authenticated WebServer route + two-session report isolation (`transport-integration.test.ts`); two-window fixture scenario, foreign ID denial, session switch and capacity tests (`recorder-core.test.ts`).                                     |
| Offline/runtime        | Packaged runtime extraction/verification and `qualifyRuntime` pass on the real binaries; missing/corrupt/wrong-arch cases fail as unavailable without PATH/download fallback (`runtime.test.ts`, `windows-acceptance.test.ts`).                      |
| Unsupported            | macOS/Linux/Windows ARM64 runtime paths reject as unsupported; headless Host loads the tool/skill; unsupported `start` spawns nothing (`runtime.test.ts`, `plugin-entry.test.ts`, `recorder-core.test.ts`).                                          |

## Explicitly unverified / remaining

- Interactive live 125/150/200% display-scaling variants and a two-window live DSH session were not
  rerun in this final pass; they are covered by the DPR and multi-window fixtures plus the 100% DPI
  live takes with native physical pixel dimensions. A fresh-DSH-start live run was also not rerun.
- Protected-content (DRM) WGC restriction was not synthesized; actual capture setup failure (invalid
  HWND) and minimized-window refusal are verified with no fallback.
- Release signing remains a separate release step; runtime license notices, build configuration
  and corresponding-source arrangements are recorded in `runtime/README.md`.

## Final conformance disposition

The implementation, generated setup output, source evidence and fixture coverage have been reviewed against
`proposal.md`, `design.md`, `specs/computer-use-recording/spec.md` and `traceability.md`. The review fixed
window identity/position matching, complete DSH-window geometry drift detection, final preview-health
confirmation, bounded terminal caching, process-tree termination, runtime capability qualification, visible
capture-border retention (`display_border=1` with client-area `capture_border=0`), first-frame progress
admission and synthetic leading black-frame trimming.
All OpenSpec tasks are complete as of 2026-12-28 with the additional runtime licensing, real Windows WGC
acceptance, authenticated transport and unsupported-environment evidence recorded above. Live DSH Desktop
composition, packaged runtime capture/encoding, native full-window capture, readable 1718×1390 DSH text at
24 fps, settings mode switching/save/restore, and in-process live-profile rollout are verified as recorded.
The remaining limits are stated above. This record is ready for spec sync and archive.
