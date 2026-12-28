# Implementation traceability

This supporting note maps the delta requirements to the delivered package and its checks.
It does not replace the normative spec.

| Requirement | Implementation | Narrow evidence |
| --- | --- | --- |
| Default-enabled packaged recorder | `packages/plugin-computer-use-recorder` manifest, fragment, setup defaults, generated setup patch | `plugin-entry.test.ts`, `validate-repo`, `validate-composition` |
| Windows Desktop availability / honest availability | `runtime.ts`, `recording.ts`, `index.ts`, Windows-only `gfxcapture` command builder | `runtime.test.ts`, `recorder-core.test.ts` |
| No additional recording permission prompts | no consent/picker/permission call in Host or Client; the tool starts directly; existing HTTP auth is required | `plugin-entry.test.ts`, code review |
| Visible invoking-session target | Client `uiSession`/`sessions` report, ReportStore, eligible-preview selection and opaque selectors | `recorder-core.test.ts` target-selection tests |
| Capture the whole DSH window natively | FFmpeg `gfxcapture` over the matched DSH client area at native physical pixels before FFV1 staging, workspace-local output only | `buildCaptureArgs` test; full-window lifecycle crop tests; manual 1718×1391 WGC/FFV1/gifski check |
| Stable and unobscured presentation | Client visibility/chrome/occlusion checks, geometry invalidation, report lease, health tick | `recorder-core.test.ts` preview acceptance; Client code |
| Visible interaction feedback | recorded DSH window pixels include preview video + React/CSS overlays; no pointer renderer duplicated | manual WGC capture of a moving test window; design evidence |
| Configured preview cadence without destructive gates | setup `app-cast.frameRate: 30`, default output 24 fps (10–30), `requestVideoFrameCallback` telemetry for status/metadata, structural preview health | `previewHealthy` ignores low cadence/gaps; 67 recorder tests; generated setup defaults |
| Configurable continuous playback | configured fps (default 24) `gfxcapture`/fps/FFV1 stage and gifski pipe, no screenshot/PNG sequence | `buildCaptureArgs`, `buildY4mArgs`, real 720×576 24 fps encode (48 frames, 2000 ms) |
| In-plugin recorder settings | volatile Host Config schema (`outputSizeMode` native by default, fixed fallback `outputWidth` 720 / `outputHeight` 576, `maxOutputBytes` 20000000, `frameRate` 24, optional `maxDurationSeconds` unset), native `plugins.row.config` page for setup and standalone rows with changed-only set/unset, per-recording config snapshot | `settings-ui.test.ts` (6), `client-bundle.test.ts`, `Config({})`/live config tests in `recorder-core.test.ts`, real native encode check |
| Optional recording duration | unset `maxDurationSeconds` by default; `resolveConfig` leaves it undefined; `buildCaptureArgs` adds `-t` only when an explicit effective limit exists; per-call may set a limit when unset or lower a configured value | config tests; no-default-cutoff, explicit 61 s per-call, and configured 45 s / lowered 5 s lifecycle tests |
| Hard output-size cap with spatial adaptation | `candidateLadder`, normalized final dimensions, `NativeEncoder` measured candidate retries, `parseGif` | media tests and real gifski encode; cap path implemented |
| One lifecycle tool / idempotent operations | `tools.ts`, `RecordingManager` request/terminal handling | `recorder-core.test.ts` start/stop retry and lifecycle tests |
| Bounded recording resources | config validation, optional explicit duration `-t` (no default cutoff), staging byte check, concurrency/one-per-renderer admission | config tests; lifecycle tests |
| Session ownership and isolation | invocation-derived owner IDs, foreign-ID denial, renderer reservation | `recorder-core.test.ts` foreign-owner test |
| Cancellation and owned cleanup | `#cancel`, cancelSession/dispose, generation/state checks, staging discard | cancel test; lifecycle code |
| Safe local output and minimal metadata | `storage.ts` workspace-root staging, no-overwrite rename, versioned metadata without target labels | saved-output test; metadata assertion |
| Packaged runtime availability | compressed `runtime/win32-x64` FFmpeg/gifski with provenance hashes, per-user extraction, no PATH/download | `runtime.test.ts`, real packaged extraction/version check |
| Lazy recording guidance | `skill.ts`, `assets/computer-use-recording/SKILL.md`, lazy provider only | `recorder-core.test.ts` lazy skill test, `client-bundle.test.ts` |
| Recording and publication remain separate | tool/skill keep local save separate; skill requires publication authorization | skill content review |

## Verification limits

- Live acceptance on Windows 11 x64 with DSH Desktop 0.4.0-rc.1 and setup/plugin 11.0.0-rc54 saved a 19.6 s, 360x252, 342,759-byte GIF from the default live DSH preview with pointer, click, double-click, drag and scroll evidence (recording 81d6c936-3a83-437b-a59c-15afbe0c72d7). The take measured 21.77 fps minimum presentation cadence and was retained without a cadence gate.
- The 96 DPI live takes (1718×1391 native window to readable 1718×1390 GIF at 24 fps) and disposable-window WGC/FFmpeg/gifski acceptance cover native capture; interactive 125/150/200% scaling, two-window live sessions and a fresh-DSH-start run remain fixture-verified rather than live-rerun.
- Protected-content (DRM) restriction was not synthesized; actual invalid-HWND capture failure and minimized-window refusal are verified without fallback.
- Runtime license notices, exact FFmpeg build configuration, pinned digests and corresponding-source locations are recorded in `runtime/README.md`; release signing remains a separate release step.
