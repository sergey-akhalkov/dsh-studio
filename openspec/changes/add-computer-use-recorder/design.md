# Design

## Context

See `proposal.md` for motivation.

The selected architecture is Windows Graphics Capture of the existing DSH Desktop window at its native physical pixel dimensions. The visible DSH window, including chat/sidebars, the preview and pointer overlays, is recorded; only the final GIF is compressed/adapted to fit the byte cap.

### Evidence and its limits

The supplied read-only inspection packs describe installed DSH `0.4.0-rc.1`. Their source findings are the local baseline, not a guarantee about every release allowed by the repository's open DSH engine floor:

- `dsh-app-cast/src/client/FloatLayer.tsx` portals the preview into the main Desktop renderer document through `shell.overlay`. The preview is not a separate native window.
- `dsh-app-cast/src/client/Panel.tsx` contains a picture surface with a frame-forwarding video layer, a separate overlay layer, and caption chrome.
- `dsh-cua-animations` renders pointer and interaction feedback into that overlay layer. The video alone does not contain the complete presentation.
- The panel exposes an accessible label and corner markers. Its CSS classes and layout are implementation details, not a public recording API.
- Caption and close chrome become visible on panel hover or focus.
- Preview size defaults to a 360 CSS-pixel long edge, supports a 240–720 CSS-pixel range, and is also constrained by the Desktop viewport.
- App-cast defaults to 15 fps. It depends on a connected viewer and the currently displayed session, and can stop on dismissal, source/viewer loss, idle expiry, or turn-end expiry.
- Native desktop feedback windows use capture exclusion. The preview's DOM overlay is a different rendering path.
- The supplied inspection found no main-window content-protection call in the inspected Desktop entrypoint. This is not proof that the actual DSH window is capturable on every system.
- DSH exposes no verified public plugin API returning the main Desktop HWND.

Relevant installed-source references are `dsh-app-cast/src/config.ts`, `src/index.ts`, `src/client/{mount,display,Panel,FloatLayer}.*`, `FloatLayer.module.css`, and the `dsh-frame-forwarding`, `dsh-cua-animations`, and `dsh-cua-windows` documentation.

Repository packaging and configuration rules come from `AGENTS.md`, `docs/contributing.md`, `docs/plugins.md`, and `packages/setup/defaults.yml`.

Upstream documentation verifies the following component capabilities:

- FFmpeg documents `gfxcapture`, explicit HWND targeting, cursor and border options, crop controls, and a maximum capture rate. Its documentation also warns that repeated frames do not establish constant source cadence. This establishes available functionality, not that an arbitrary Windows FFmpeg binary includes it. [FFmpeg gfxcapture documentation](https://ffmpeg.org/ffmpeg-filters.html#gfxcapture).
- Windows provides `CreateForWindow(HWND)` for creating a capture item. That interface's documented minimum is Windows 10 version 1903; the recorder's eventual supported floor must also satisfy the selected FFmpeg build and DSH. [Microsoft CreateForWindow](https://learn.microsoft.com/en-us/windows/win32/api/windows.graphics.capture.interop/nf-windows-graphics-capture-interop-igraphicscaptureiteminterop-createforwindow).
- Removing the system capture border can require a separate access request. The recorder retains the border and does not request borderless capture. [Microsoft IsBorderRequired](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.isborderrequired).
- gifski accepts a YUV4MPEG pipe from FFmpeg and supports spatial and quality controls; its estimated output size is not a hard size guarantee. Release 1.34.0 is a concrete published baseline for qualification. [gifski usage](https://github.com/ImageOptim/gifski/blob/main/README.md), [gifski 1.34.0](https://github.com/ImageOptim/gifski/releases/tag/1.34.0).
- Video-frame callbacks expose presentation-related counters and timing, but do not by themselves prove that native capture contains the complete composited window. [Video-frame callback API](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback).

The selected design follows from those facts. Reliable session mapping, complete occlusion detection for supported layouts, accurate native window bounds, readable output and sustained capture remain implementation acceptance gates.

## Goals / Non-Goals

**Goals:**

- Preserve readable visible DSH content and preview interaction presentation, including pointer travel, single and double clicks, drag feedback, scroll-related feedback, and reduced-motion/static presentation.
- Capture continuously between successful start and explicit stop, including pauses between Computer Use calls within the same turn.
- Produce a configurable logical timeline (default 24 fps, 10–30), native DSH window pixels by default (fixed output fallback 720×576), and a GIF no larger than 20,000,000 bytes; expose output mode/size, weight, cadence and optional maximum duration (empty by default = no limit) in the plugin's own Configure page.
- Keep every persistent media intermediate local to the workspace and treat the whole DSH window as sensitive content.
- Use normal plugin integration and setup/profile configuration with no DSH source changes.
- Reject uncertain ownership, unsupported layouts, or capture restrictions rather than recording an unintended source; tolerate presentation cadence dips.

**Non-Goals:**

- Directly tapping, replacing, or duplicating the app-cast frame-forwarding consumer.
- Recording the target application directly, the display, or screenshots.
- macOS, Linux, Windows ARM64, Web-only, or headless capture.
- Audio, input transcripts, automatic redaction, synthetic pointer reconstruction, or a recording editor.
- Recording across turns, automatically reopening dismissed previews, or extending app-cast lifetime with synthetic activity.
- Automatic publication or a guarantee that a destination accepts a 20 MB GIF.

## Decisions

### 1. Capture the whole DSH window natively

Use this pipeline:

`DSH Desktop window → FFmpeg gfxcapture/WGC at native client pixels → configured-fps FFV1/Matroska staging → FFmpeg spatial conversion/Y4M pipe → gifski → independent validation → GIF and metadata`

WGC records the window's rendered pixels, including the DSH interface, preview and React/CSS pointer/interaction layers. The recorder preserves that presentation without upscaling the smaller preview panel and without recreating animation logic. The preview still supplies the session target and health signal.

The whole DSH window enters private workspace-local staging; only the encoded GIF and sanitized metadata are published. Recordings intentionally include visible DSH content, so chat and sidebars may contain secrets or unrelated private data: keep them out of view during a take. Discard all unpublished staging on failure/cancel.

Disable capture of the real system cursor so it does not add a second pointer over the DSH-rendered pointer. Retain the operating-system capture indicator using the selected build's explicit border option. Do not request border suppression or additional capture access.

Use the explicit, validated DSH HWND. Never fall back to title-only capture, a foreground window, a monitor, or the target application's HWND.

Rejected alternatives:

- Screenshot polling violates continuous-capture and smoothness requirements.
- A video-element stream omits sibling React/CSS overlays.
- A second consumer of the existing frame-forwarding channel conflicts with the inspected consumer contract.
- Re-rendering overlay data adds another compositor and does not record exactly what the preview displays.
- Browser display/region capture introduces a picker or permission path.
- A custom WGC recorder is unnecessary for this design: FFmpeg remains the capture engine. A small packaged PowerShell/Win32 locator queries window identity and geometry, but it does not implement capture.

### 2. Split Client observation from Host capture and storage

The Client owns:

- Discovery of eligible visible previews in its Desktop renderer.
- Association with the session currently displayed by that renderer.
- Structural compatibility checks.
- Picture bounds, visibility, chrome state, overlap checks, device-pixel ratio, zoom-related geometry, and video presentation telemetry.
- A versioned, bounded report stream tied to its authenticated connection and observer generation.

The Host owns:

- Tool invocation identity, admission, lifecycle, and limits.
- Validation of Client report provenance and freshness.
- Mapping the renderer to one native DSH window.
- FFmpeg and gifski process supervision.
- Media validation, output storage, and cleanup.

Reports contain no image pixels. Clients cannot supply executable paths, shell fragments, output paths, or arbitrary native capture handles.

Use supported DSH Client/Host transport and connection/session context. Do not infer the invoking session from panel titles, a globally active session, or a caller-supplied session ID. Do not subscribe to a new app-cast viewer merely to obtain metadata: doing so can establish a different capture lifecycle. The implemented bridge uses a bounded authenticated HTTP report from the Client and resolves the invoking session from DSH's `uiSession`/`sessions` services.

The serial foundation must establish the actual transport and displayed-session contract from the supported DSH sources. If it cannot establish that association without modifying DSH, recording is unavailable. The design does not substitute a guessed association.

### 3. Check DOM compatibility and target selection

Discover panels through a supported structural adapter:

- Accessible section label.
- Expected picture surface and video placement.
- Expected overlay region and panel corner markers.
- Expected caption and close-control relationships.
- Known clipping, transforms, and stacking behavior.

Do not depend only on generated CSS class names. Do not change DSH styles, insert replacement overlays, remove chrome, or move the preview.

A compatibility adapter is accepted only with fixtures and Windows acceptance for its observed layout. A matching DSH version string alone is insufficient. Unsupported or ambiguous structure returns `preview_layout_unsupported`.

`status` without a recording ID returns eligible targets only for the invoking session's authenticated renderer. Each target has a short-lived opaque selector and an ephemeral descriptive label.

`start` accepts an optional opaque target selector or an exact visible label. With no selector, exactly one eligible preview must exist. Multiple matches return `target_required`; zero matches return `preview_unavailable`. Labels are not authorization credentials. Once selected, the preview's identity and observer generation remain fixed; never retarget after replacement or dismissal.

### 4. Map HWND, DPI, zoom and native window bounds explicitly

The native locator queries candidate top-level DSH windows, their process identity, client-area geometry, visibility, minimized state, and relevant display scaling. It performs no elevation or UI interaction.

Match these observations against the authenticated Desktop renderer report. A process name or title alone is insufficient. Two indistinguishable windows are an unavailable condition, not permission to choose the first.

The coordinate transform must account for:

- DOM viewport coordinates and browser zoom.
- Device-pixel ratio and per-monitor DPI.
- Native client-area origin and window decorations.
- The actual WGC frame origin and dimensions for the pinned capture configuration.
- Fractional CSS coordinates and inward pixel rounding.

Use preview geometry to verify that the preview lies inside the matched DSH client area and to monitor its health. Capture the full client area at native physical pixels; do not assume that multiplying by `devicePixelRatio` alone is correct.

The capture rectangle is fixed for the entire recording. Changing the preview rectangle, Desktop window position or size, display, DPI, zoom, fullscreen state, or relevant clipping geometry fails the recording. The initial implementation deliberately does not follow moving geometry.

A visible caption signals preview hover/focus and invalidates preview health. Therefore:

- Require the panel not to be hovered or focused at start.
- Require caption/close chrome to remain hidden.
- If hover or focus reveals chrome, fail and discard unpublished output.
- Do not hide chrome with injected CSS or bypass preview health for capture.

Preview CSS size no longer limits recorded resolution: the raw capture uses the DSH window's native physical pixels. Output mode defaults to native window size; fixed mode uses width×height (even edges 240–1440, fallback 720×576). The final GIF encoder starts at full target size, quality 100 and may adapt only its own output to fit the byte cap. This keeps DSH text readable instead of upscaling a 360 px preview.

### 5. Require visibility and continuous health

The invoking session's preview must already exist and be streaming. The recorder does not trigger a CUA operation, request an application grant, open a preview, dismiss UI, focus a window, or wake a minimized Desktop window.

Require:

- A visible, unminimized, capturable DSH Desktop window.
- A connected and visible renderer displaying the invoking session.
- A wholly visible picture surface with the supported video/overlay structure.
- No intersecting DSH dialog, menu, notification, other preview, or unsupported covering layer.
- Hidden preview caption/close chrome.
- Stable geometry; presentation cadence is measured for status and metadata without a hard acceptance threshold.

Observe DOM mutations, resize/layout changes, document visibility, session changes, video state, and connection lifecycle. Check supported stacking and overlay containers as well as hit testing: point hit tests alone can miss pointer-events-disabled visual overlays. Unknown intersecting composition fails closed.

External OS windows and DSH-internal overlays are different: WGC window capture does not use a desktop screenshot, but a DSH dialog covering the preview is part of the captured DSH window. External occlusion does not authorize broader capture; only structural preview loss, geometry drift, chrome/occlusion, or loss of the streaming preview fails.

Use generation-tagged reports and a short liveness lease. Check health through capture termination and obtain a final valid report before publication. A stale report, app freeze, source loss, dismissal, session switch, or observation failure invalidates the whole recording.

DOM observation and native capture are not atomic. A transient invalid frame can enter private staging before a fault is detected. Such staging is never published and is removed. Acceptance must establish that supported transient overlays and geometry changes are detected; the design does not claim that generic DOM hit testing proves this for arbitrary future DSH layouts.

### 6. Configure app-cast through normal setup defaults

Add this complete owner-default configuration to `packages/setup/defaults.yml`, using the inspected schema as the implementation baseline:

```yaml
- id: app-cast
  config:
    frameRate: 30
    resizeSettleMs: 120
    maxWindowsPerSession: 3
    minWindowSize: 80
    idleTimeoutMs: 60000
    turnEndTimeoutMs: 10000
    helperTimeoutMs: 10000
    connectTimeoutMs: 10000
    reconnectDelayMs: 1000
```

Verify the complete schema against the actual supported DSH version during implementation. A patch replaces the entire configuration object, so newly required fields must be reviewed and restated rather than silently omitted.

This is a setup-wide preview configuration change. It increases preview work even when no recording is active. It is not a DSH source change, a runtime profile rewrite, or a new Computer Use provider selection.

Keep the existing lifetime timers. Recording is scoped to one open turn and fails if preview expiry interrupts it. Do not fabricate activity to keep the preview alive.

Profile overrides retain precedence. Standalone installation documents the same prerequisite but does not insert a foreign app-cast row through the plugin fragment. Status reports effective cadence/configuration when available. A profile retaining 15 fps remains eligible; low cadence or gaps never reject a preview or destroy a recording.

### 7. Preserve a genuine configurable timeline

Set capture's maximum rate, FFmpeg `fps`/`-r`, gifski `--fps` and the staging timeline to the configured frame rate (default 24 fps, range 10–30). Use monotonic timing; each logical output frame represents 1000/fps ms, with gifski's 10 ms GIF delays representing fractional rates such as 24 fps as a variable centisecond pattern.

Distinguish three measurements:

1. App-cast video presentation into the renderer.
2. Delivery and progress of WGC capture.
3. The encoded GIF timeline.

A configured frame rate or an FFmpeg output counter alone proves neither of the first two.

Observe video-frame metadata for status and metadata rather than counting changes in image pixels: identical content can be delivered in valid successive samples. The setup configures app-cast at 30 fps and the output timeline defaults to 24 fps (range 10–30, editable in the plugin's Configure page).

Do not impose hard cadence thresholds. Low cadence, presentation gaps or a transient renderer stall while an agent turn streams MUST NOT make a visible preview ineligible, abort an active take or fail finalization. Keep the rolling reports for visibility, chrome/occlusion, geometry, renderer liveness and observed cadence metadata. Finalization fails only when the preview is missing, hidden, obscured, moved/resized or no longer streaming.

Repeated pixels are valid for static content. Normal sampling of a healthy 30 fps preview into the configured frame rate is also valid. Repeating stale frames to conceal a stalled source, deleting slow intervals, or speeding playback is not.

FFmpeg's duplicate-frame behavior must be explicitly understood for the pinned build. Do not count synthetic startup black frames as successful capture. Start the recording interval only after preflight and the first valid captured frame. The tool returns that actual start time.

Stop ends at the next configured frame boundary. Playback duration must match the admitted interval within one configured frame period. Do not add a final-frame hold, omit thinking pauses, or concatenate separate recording blocks.

Acceptance uses timed moving fixtures, not only file headers: inspect decoded GIFs for pointer movement, clicks, double clicks, drags, scrolling, and static/reduced-motion feedback.

### 8. Stage losslessly and adapt only spatial properties

Write native-window configured-fps video to FFV1 in Matroska using a lossless pixel format supported by the qualified build. Keep all timestamps and the full admitted duration. No PNG/JPEG frame files or screenshot attachment pipeline is involved.

On stop:

1. Close and validate the staging stream.
2. Decode it with FFmpeg.
3. Scale without changing aspect ratio or upscaling.
4. Pipe YUV4MPEG directly to gifski.
5. Close the candidate and independently decode it.
6. Measure actual file bytes and verify dimensions, timeline, duration, and completeness.
7. Publish only a valid candidate within the effective byte cap.

Use a bounded spatial ladder:

- Begin at native DSH window pixels by default, or the configured fixed width×height when fixed output mode is selected.
- Try each distinct dimension at multipliers `1.0`, `0.85`, `0.70`, `0.55`, `0.40`, and finally a 240-pixel long edge.
- At each dimension try spatial/lossy quality levels 100, 90, and 80.
- Keep motion quality at its maximum so adaptation does not intentionally smear interaction motion.
- Set dimensions explicitly rather than relying on gifski's automatic resizing.
- Never change the configured fps timeline or recording duration between attempts.

This gives at most 18 attempts. Try the highest-resolution candidates first. Every attempt starts from lossless staging, never from a previous GIF.

The quality ladder is a design policy, not a measured guarantee of readability or successful size fitting. Candidate validation and acceptance fixtures must verify preservation of small pointer/click features. If the full recording cannot fit within the quality floor, attempt bound, and encoding deadline, return `size_budget_unreachable` or the applicable failure. Return no shortened or oversized GIF.

A GIF encoder may coalesce visually identical frames and represent a fractional frame period with a variable centisecond delay pattern. Independent validation expands their durations onto the configured logical grid and verifies equivalent playback coverage. Coalescing identical holds is not permission to remove changing frames or lower the configured effective animation frame rate.

The final byte limit is exactly 20,000,000 bytes, including all GIF headers, extensions, image data, and trailer. No estimate or encoder progress value substitutes for the closed-file measurement.

Use non-looping playback. Metadata reports logical frame count and physical GIF image-block count separately.

### 9. Lifecycle tool, ownership, and bounds

Expose exactly one direct tool: `computer_recording`.

| Operation | Inputs | Result |
| --- | --- | --- |
| `start` | Required request ID; optional target selector; optional duration and byte limits (duration may set a limit when none is configured or lower a configured value) | Validate prerequisites and ownership, perform preflight, then return an owned recording ID and `recording`, or an actionable failure |
| `status` | Optional recording ID | Report availability and eligible targets, or the owner's recording state and progress |
| `stop` | Recording ID | End capture, finalize once, and return the shared terminal result |
| `cancel` | Recording ID | Stop owned processes, invalidate pending work, and remove unpublished owned data |

Do not accept arbitrary HWNDs, CSS selectors, executable paths, shell arguments, or output-directory overrides.

States are:

`starting → recording → finalizing → saved`

Terminal alternatives are `failed` and `cancelled`. Availability diagnostics are separate from recording states.

Defaults and hard bounds:

| Setting | Default | Bound |
| --- | --- | --- |
| `frameRate` | 24 | Integer 10–30; volatile plugin setting; no per-call override |
| `maxDurationSeconds` | empty (unset; no limit) | Optional positive integer, volatile plugin setting; blank unsets; calls may set a limit when unset or only lower the configured value |
| `maxOutputBytes` | 20000000 | Integer 65536–20000000; volatile plugin setting (UI 0.1–20 MB); calls may only lower it |
| `outputSizeMode` | native | `native` uses real DSH window pixel dimensions; `fixed` uses width×height |
| `outputWidth` | 720 | Fixed-mode fallback; even integer 240–1440; volatile plugin setting |
| `outputHeight` | 576 | Fixed-mode fallback; even integer 240–1440; volatile plugin setting |
| `maxConcurrentRecordings` | 2 | Integer 1–2 per Host |
| `maxStagingBytes` | 1073741824 | At most 1 GiB per recording |
| `maxCapturePixels` | 8294400 | At most 8,294,400 captured window pixels per frame |
| `preflightTimeoutMs` | 10000 | Fixed initial implementation bound |
| `finalizationTimeoutMs` | 120000 | Fixed initial implementation bound |
| `reportIntervalMs` | 250 | Maximum normal health-report interval |
| `reportLeaseMs` | 1000 | Missing lease fails active capture |
| `maxEncodeAttempts` | 18 | Fixed upper bound |

The setup restates the complete recorder configuration. Invalid configuration reports unavailable rather than silently relaxing bounds.

Reserve one unfinished recording per session/agent owner and at most one per Desktop renderer. Two concurrent recordings require two independently verified renderers/windows. Count finalization against the Host limit.

Ownership derives from authenticated DSH invocation context, not tool arguments. A recording ID or target selector does not confer authority.

Repeated `start` with the same owner, request ID, and arguments joins or returns the original operation. Reusing the request ID with different arguments fails. A new request while that owner is active returns `already_active`.

Repeated stop joins one finalization and returns the same retained terminal result. Repeated cancel is harmless. Cancel before the atomic save commit prevents publication; cancel after save reports `already_saved` and preserves the artifact.

Retain a bounded owner-scoped terminal cache for 15 minutes, at most 128 entries per Host. Evicted IDs return an expired/unknown result and never initiate capture or recreate output.

Status includes state, elapsed duration, selected target's ephemeral label, crop and output dimensions, configured and observed cadence, staging bytes, effective limits, current encoding attempt, and sanitized failure/cleanup details. Do not expose another owner's activity or target labels.

Reaching an explicit duration limit, staging, memory, or processing bound before explicit stop fails the recording. Do not auto-save a partial clip. There is no default duration cutoff and no successful `duration_limit` or `size_limit` truncation outcome.

### 10. Cancellation, disposal, and storage

Cancel unfinished recordings on turn end, agent disposal, plugin disable/replacement, and invocation cancellation while start or stop is pending. Preview or renderer loss is a capture failure. Both paths stop owned work and remove unpublished output.

Use generation tokens and serialized terminal transitions. Supervise child-process trees with bounded queues and Windows process-lifetime control; terminate owned children on cancellation or deadline. Do not accumulate unbounded raw frames or buffer the entire Y4M stream in Node memory.

Save only beneath the invoking workspace:

- `.dsh/design/recordings/<id>/recording.gif`
- `.dsh/design/recordings/<id>/recording.json`

Require a resolvable workspace and existing file-policy authority. Reject traversal, unsafe symlinks/reparse points, collisions, and redirected destinations. Never overwrite another artifact or request a new permission to bypass file policy.

Use private, randomly named staging under the same output parent, with an ownership marker. Keep it separate from the final directory. Publish the completed directory only after both files are closed, validated, and ready for a no-replace atomic rename.

Versioned metadata contains:

- Recording ID and `captureMethod: "wgc-dsh-window"`.
- Relative artifact filename and MIME type.
- Source CSS/physical dimensions and final dimensions.
- Logical fps, logical frame count, GIF image-block count, and playback duration.
- Actual byte count and effective byte cap.
- Aggregate cadence measurements and spatial adaptation settings.
- Completion reason `stopped`.
- Plugin, DSH, and media-runtime versions.

Do not persist window titles, HWNDs, application handles, session/agent IDs, action arguments, typed text, absolute machine paths, or full-window images in metadata or diagnostic logs. The owner-facing tool result may return absolute local paths and an ephemeral preview label.

Cleanup touches only demonstrably owned unpublished directories and processes. Preserve saved artifacts and unrelated files. Recover abandoned staging only after establishing that its owner is no longer active; age alone is insufficient. Report locked-file cleanup failures instead of broadening deletion.

No automatic saved-artifact retention job is added.

### 11. Runtime packaging and licensing

Ship pinned Windows x64 FFmpeg and gifski as explicit publishable compressed runtime assets; unpack them once into a verified per-user cache, never through an installed plugin lifecycle script or recording-time network download. Ship the read-only PowerShell/Win32 window locator with the plugin scripts. No ffprobe is required because the Host validates GIF structure internally and probes staging duration through the pinned FFmpeg.

Record immutable upstream versions/commits, build configuration, source locations, binary digests, architecture, and license notices in a runtime provenance file. Use exact versions for any JavaScript runtime dependencies and the repository's normal dependency hoisting.

Qualification must inspect the actual binaries:

- `gfxcapture` with explicit HWND selection and required border/cursor behavior.
- D3D11 download, crop, fixed-rate processing, and required color conversion.
- FFV1 encoding/decoding and Matroska support.
- Y4M pipe compatibility with the pinned gifski.
- gifski's explicit sizing, quality, timing, and non-looping options.
- Offline execution without a PATH-installed media tool.
- Startup under supported Windows security policy without elevation or an interactive grant.

Release 1.34.0 is the gifski qualification baseline; lock the actual tested binary and source identity. The FFmpeg release/build is selected by this capability qualification, not by assuming all distributions enable `gfxcapture`.

FFmpeg licensing depends on enabled components. Record the actual binary's configuration and comply with the applicable LGPL/GPL distribution obligations. gifski is AGPL-3.0-or-later; include the license and corresponding-source arrangements and review distribution of the chosen integration. Separate process execution is not a blanket licensing exemption. These are release gates, not completed legal or packaging findings. [FFmpeg licensing](https://ffmpeg.org/legal.html), [gifski license](https://github.com/ImageOptim/gifski/blob/main/LICENSE).

A missing, corrupt, blocked, or incompatible runtime leaves the plugin loadable and returns unavailable. Never download a replacement or switch capture paths during recording.

### 12. Plugin composition and lazy guidance

Use the standard package identity and row:

- Package `@dsh-studio/plugin-computer-use-recorder`.
- Row `dsh-studio-computer-use-recorder`.
- Skill `computer-use-recording`.

Provide Host exports, `dsh.client`, `./client`, the fragment, locale metadata, SVG icon, composite Host project, and publishable runtime/skill assets. Client `platform: "web"` follows the loader convention; runtime checks still restrict recording to Windows Desktop.

The fragment mounts only this package. The setup configures the existing app-cast row through owner defaults, not by inserting duplicate shipped rows. Follow shared version and byte-identical engine rules. Generate all patches, built output, and setup vendoring through the repository commands.

Enabled means discoverable, not recording. Register the skill lazily, preserve local skill precedence, and add no always-on prompt. The Client performs no pixel capture and starts no recorder process at activation.

The skill explains:

1. Load existing Computer Use guidance and use an already-authorized, sanitized demonstration.
2. Make the invoking session's preview visible before starting.
3. Enlarge and position it, move the real pointer away, remove preview focus, and keep geometry stable.
4. Check availability and select a visible target.
5. Wait for successful `start` before performing the demonstration.
6. Complete and explicitly stop within the same turn, respecting any explicit duration limit.
7. Inspect the decoded GIF for readable content and interaction feedback.
8. Cancel on error; never retry the application's actions automatically.
9. Treat publication as separately authorized work.

There is no recording-specific consent question, OS capture picker, new application grant, or profile mutation. Existing Computer Use and file policies continue to apply. Missing prerequisites produce diagnostics instead of prompts.

For PR evidence, confirm publication authorization before any upload, use an available authorized attachment mechanism, and reference only its actual resulting URL. Check the destination's current limits separately; the recorder's 20,000,000-byte cap is not an upload-compatibility guarantee.

### 13. Verification and implementation gates

Normal tests use synthetic DOM/media fixtures and fake native adapters. They do not capture the developer's desktop.

Future Windows acceptance uses a disposable DSH profile and sanitized application, with explicit test authorization. Required evidence includes:

- Correct session/renderer/HWND binding, duplicate labels, and ambiguous windows.
- Crop accuracy at 100%, 125%, 150%, and 200% DPI, browser zoom, and multiple monitors.
- Hidden, minimized, protected, dismissed, replaced, and internally obscured previews.
- Hover/focus chrome and transient pointer-events-disabled overlays.
- App-cast 15 fps and 30 fps previews, source stalls, and renderer throttling; low cadence or gaps never reject a preview or destroy a take, and the output timeline stays at the configured frame rate (24 fps by default).
- Continuous recording across Computer Use call boundaries.
- Decoded pointer travel, single/double clicks, drag, scroll, and reduced-motion/static feedback.
- Full-duration configured-fps playback, native DSH window pixels by default, readable decoded DSH text, fixed-mode output when selected, and measured output at or below 20,000,000 bytes.
- Spatial adaptation and explicit failure when no candidate fits.
- Offline packaged runtimes and missing/corrupt runtime diagnostics.
- Cancellation, limits, atomic storage, ownership, and cleanup.

The full-lifecycle multi-session load scenario starts A and B in distinct verified Desktop windows, attempts foreign-ID access, switches A's displayed session, stops B, cancels B during encoding, replaces the plugin while old work completes, and starts a fresh recording after recovery. Variants cover a saved artifact and turn completion. Verify no cross-owner disclosure, retargeting, duplicate registration, stale save, leaked process, or deletion of saved/foreign files.

No handlers for `tools/pre-execute`, `tools/result`, `agent/pre-step`, or `turn-stopping` are required. If implementation introduces them, reproduce the same full-lifecycle scenario with those handlers active.

Failure of a foundational acceptance gate blocks support or release. It does not authorize DSH patches, screenshot fallback, a different capture source, or weakened timing requirements.

## Risks / Trade-offs

- [Preview DOM is not a public contract] → Use structural adapters, fixtures, and fail-closed compatibility checks.
- [Renderer/session/HWND association is ambiguous] → Require authenticated mapping and unique native correlation; reject uncertainty.
- [DPI, zoom, or frame-origin error includes surrounding UI] → Validate physical transforms and crop fixtures before support is claimed.
- [WGC or security policy blocks DSH capture] → Report unavailable without escalation, permission requests, or fallback.
- [DOM observation misses transient composition changes] → Test supported overlay behavior and reject unknown layouts; never claim universal occlusion detection.
- [App-cast defaults or profile overrides remain at 15 fps] → Ship 30 fps setup defaults, record measured cadence, and keep takes alive through dips; keep the output timeline at the configured frame rate (24 fps by default).
- [Preview timers or session navigation end the source] → Keep one-turn scope and fail without a partial artifact.
- [Preview resolution limits readable evidence] → Recommend enlargement before recording and never claim raw application resolution.
- [Spatial adaptation erases small feedback] → Keep motion quality high, enforce a quality floor, and inspect decoded acceptance fixtures and saved evidence.
- [Lossless staging and repeated encoding are expensive] → Bound explicit duration limits, dimensions, staging, processes, attempts, and deadlines.
- [FFmpeg build lacks required support] → Qualify and pin the actual binary; no PATH or download fallback.
- [Runtime distribution creates licensing and security obligations] → Record provenance, notices, build configuration, and source arrangements before release.
- [Windows-only scope limits portability] → Keep unsupported environments loadable with explicit unavailable status.

## Migration Plan

There is no existing recorder state to migrate and no automatic recording resumption.

Implement the new package and its complete setup defaults, including app-cast at 30 fps. Build and generate only after source inputs stabilize. Commit generated output through the normal workflow.

Existing profile overrides remain authoritative. Profiles without an eligible preview/capture environment receive a dormant recorder with diagnostics.

Rollback disables the recorder row or returns to a verified setup release. Disabling only the recorder does not revert the separate app-cast owner default; restoring the previous preview cadence requires the normal setup/profile configuration path. Saved artifacts remain user-owned.

Release, live-profile rollout, and archive are separate workflow steps. This design revision performs none of them.
