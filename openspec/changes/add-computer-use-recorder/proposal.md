# Proposal

## Why

Computer Use already displays application content and interaction feedback in the DSH preview, but the setup cannot save that composited presentation as smooth, portable evidence. Record the visible preview continuously so agents can produce reviewable GIFs without DSH source changes or additional recording permission prompts.

This design-only revision was prepared by Codex under the user-selected Windows Graphics Capture architecture. It contains no implementation, PoC, performance, or platform-verification claims. All implementation tasks remain unchecked.

## What Changes

- Add the Windows-only Host+Client `@dsh-studio/plugin-computer-use-recorder` bundle, with row `dsh-studio-computer-use-recorder`, enabled by default in the setup.
- Capture the existing DSH Desktop window through Windows Graphics Capture and crop its visible preview picture, including the already rendered video and React/CSS pointer and interaction overlays.
- Use continuous FFmpeg capture and lossless staging, followed by gifski encoding at a configurable logical timeline (default 24 fps, 10–30).
- Enforce a hard output limit of 20,000,000 bytes through spatial adaptation. Never meet the limit by reducing frame rate, shortening coverage, accelerating playback, or omitting intervals.
- Add one `computer_recording` lifecycle tool with start, status, stop, and cancel operations, session ownership, explicit target selection when needed, bounded concurrency, and safe local output.
- Require an existing visible preview for the invoking session, a capturable DSH Desktop window, and stable unobscured preview geometry. Measure source cadence for status and metadata without hard rejection thresholds; fail closed only when structural prerequisites are lost.
- Configure the shipped `app-cast` row to 30 fps through complete setup defaults. Preserve its other documented defaults and profile override precedence; do not modify DSH code or dynamically rewrite the profile.
- Expose the recorder's own settings page in the Plugins UI for output width, height, maximum weight, frame rate and optional maximum duration, defaulting to 720×576, 20 MB, 24 fps and empty duration (no limit).
- Add the lazy `computer-use-recording` skill without an always-on prompt contribution.
- Ship pinned media runtimes without install-time scripts or recording-time downloads.
- Keep saving separate from publication authorization. A saved GIF does not authorize an upload, PR modification, commit, or release.

## Capabilities

### New Capabilities

- `computer-use-recording`: continuous recording of an invoking session's visible DSH preview into bounded local GIF evidence, including interaction feedback, lifecycle, availability, session isolation, safe storage, and on-demand guidance.

### Modified Capabilities

None. The change follows the existing setup composition, profile precedence, and lazy skill contracts. The new capability owns its recorder-specific behavior and tolerant cadence reporting.

## Impact

Future implementation affects:

- `packages/plugin-computer-use-recorder/**`: Host and Client code, Windows window-identification support, media runtimes, skill, package metadata, tests, and documentation.
- Root TypeScript references, exact dependency pins where needed, and the lockfile.
- `packages/setup/defaults.yml`, including a complete `app-cast` configuration with `frameRate: 30`.
- Generated plugin patches, built Host/Client output, setup composition, and vendored publishable files.
- `README.md`, `docs/plugins.md`, and `docs/install.md`.

The initial runtime target is Windows x64 Desktop. macOS, Linux, Windows ARM64, Web-only, and headless environments remain unavailable without breaking plugin loading.

The design relies on observed DSH preview DOM structure rather than a public preview-geometry contract. Session-to-renderer-to-HWND mapping, DPI/zoom crop accuracy, capture restrictions, cadence reporting, and runtime packaging require future implementation evidence before support is claimed.

The full-lifecycle multi-session scenario covers two independently mapped Desktop windows, foreign recording IDs, session switching, capture loss, cancellation during encoding, turn completion, plugin replacement, late completion, and recovery. No live-profile changes or Desktop restart are part of this design-only revision.
