# Windows acceptance workflow

Use a throwaway DSH profile and a disposable local test window. Never use a work account, real inbox or production
data for acceptance. No step changes DSH source, grants an application automatically or requests a new permission.

## Preconditions

1. Install the complete `win32-x64` runtime assets and verify `runtime.provenance.json` matches the extracted
   executables in the per-user cache.
2. Start DSH on a supported Windows x64 Desktop build with the setup bundle or the individual recorder bundle.
3. Open a session and its right-sidebar preview for an already-authorized disposable application.
4. Keep the preview visible and streaming; enlarging it toward 720 CSS pixels is optional because capture now uses
   the native DSH window pixels. Move the real pointer away from the preview and remove focus so chrome stays hidden.
   Keep the DSH window visible, unminimized and unobstructed by DSH dialogs.
5. Confirm `app-cast` is effectively at 30 fps and the test application has visible moving state. Check the plugin's
   own settings for the expected defaults: output size native (fixed fallback 720×576), weight 20 MB, frame rate
   24 fps, max duration empty.

## Acceptance matrix

| Area                   | Procedure                                                                                                                      | Evidence                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Availability           | Call `computer_recording status`; check target list, platform and runtime diagnostics                                          | unavailable/success response                                                                                                                                                                                          |
| Settings               | Open Settings → Plugins → Computer Use recorder; check defaults and save changed values                                        | native window size, fixed fallback 720×576, weight 20 MB, frame rate 24 fps, duration empty; next take uses saved values; clearing duration restores no limit                                                         |
| Start/stop             | Start with a unique requestId, wait for `recording`, run a 2–3 s demonstration, stop                                           | saved MP4, metadata, byte count                                                                                                                                                                                       |
| Pointer/click feedback | Move, single-click, double-click, drag and scroll in the test app                                                              | decoded playback shows pointer travel, press/ripple, both clicks, drag trace and scroll movement                                                                                                                      |
| Reduced motion         | Enable DSH reduced-motion/static feedback and repeat a short click/drag                                                        | static pointer and click/trace feedback still appear                                                                                                                                                                  |
| Static window          | Keep the preview unchanged for 2 s                                                                                             | MP4 duration covers the interval; decoded frames cover it                                                                                                                                                             |
| Cadence                | Compare presentation reports with decoded duration and inspect stalls                                                          | cadence is recorded; dips never reject or destroy a take; output timeline is the configured fps                                                                                                                       |
| Window/DPI             | Repeat at 100%, 125%, 150% and 200% scaling and with browser zoom                                                              | native window dimensions recorded; DSH text readable                                                                                                                                                                  |
| Geometry loss          | Move/resize the preview, hover it, open a DSH dialog over it, minimize or switch the session                                   | recording fails without a partial MP4                                                                                                                                                                                 |
| Limits                 | Record past 30 s without a configured limit; set a duration limit and request a lower byte cap; try a high-entropy recording   | no default duration cutoff; explicit duration failure without a partial MP4; failure when no candidate fits; never shortened/silent truncation                                                                        |
| Native readability     | Record a full DSH window with colored text on light/dark panels and inspect decoded 1:1 frames from the MP4 and lossless stage | DSH colored text readable at native window dimensions; no unexplained color shift versus the lossless stage; residual 4:2:0 softness recorded; only the final MP4 is compressed, never upscaled from a 360 px preview |
| Cancellation           | Cancel during capture and during finalization                                                                                  | no published MP4; owned staging removed                                                                                                                                                                               |
| Isolation              | Run two sessions/windows and use a foreign recording ID                                                                        | foreign access denied; independent recordings                                                                                                                                                                         |
| Offline/runtime        | Disable networking; run from installed layout; remove/corrupt one runtime                                                      | local recording succeeds; bad runtime reports unavailable, no download/PATH fallback                                                                                                                                  |
| Unsupported            | Invoke status/fixtures for macOS/Linux/Windows ARM64/Web/headless                                                              | loadable plugin, explicit unsupported/unavailable, no capture process                                                                                                                                                 |

Record OS build/architecture, DSH and media-runtime versions, DPI/zoom, crop geometry, presentation cadence,
encoding attempts, final dimensions/bytes/duration, cancellation outcome and whether each check was observed,
failed or not run. Windows success does not verify macOS. Do not run this matrix against the live profile from a
hosted session; use a separately authorized test environment.

The opt-in `DSH_RECORDER_ACCEPTANCE=1` Windows suite (`test/windows-acceptance.test.ts`) exercises the packaged
FFmpeg runtime against a disposable sanitized window and verifies the real invalid-HWND failure path.
The current verification record is in the archived change's `conformance.md`.
