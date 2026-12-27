# Tasks

Prepared by Codex. This is a design-only revision: every checkbox describes future implementation or verification. No implementation, PoC, platform acceptance, or passing check is claimed.

Complete the serial foundation before dispatching three disjoint lanes. Commit frozen contracts and fixtures so each lane can consume them without depending on another lane's implementation. Shared entrypoints, package manifests, setup defaults, repository documentation, and generated output belong to the serial integration tail.

Each task includes its completion evidence. Prepare tests with the implementation; execute build and affected checks after the corresponding implementation inputs stabilize, following repository cadence. Do not build or generate against moving inputs.

## 1. Serial foundation — contracts, compatibility evidence, and fixtures

Owned paths: `packages/plugin-computer-use-recorder/src/host/contracts.ts`, `packages/plugin-computer-use-recorder/test/contracts/**`, `packages/plugin-computer-use-recorder/test/fixtures/**`, and this OpenSpec change directory.

- [x] 1.1 Freeze the tool schema, target selectors, ownership keys, Client report protocol, lifecycle transitions, limits, native-locator interface, runtime adapter, media results, and metadata schema; verify a traceability table maps every delta requirement to a contract or documented behavioral obligation.
- [x] 1.2 Inspect supported DSH Client transport, authenticated connection context, displayed-session state, and preview structure; deliver versioned source evidence and fixtures proving how a report is bound to the invoking session, and mark recording unavailable if that binding cannot be established without DSH changes.
- [ ] 1.3 Perform a separately authorized Windows PoC using a throwaway profile and sanitized preview to establish renderer-to-HWND mapping and the fixed WGC crop; verify unique mapping, ambiguous-window refusal, physical coordinates, DPI, zoom, window decorations, and no surrounding chat pixels in cropped staging.
- [ ] 1.4 Qualify the FFmpeg WGC path with the system capture border retained and no picker or new grant; verify actual capture support, cursor exclusion, protected/minimized-window behavior, first-frame readiness, and that no full-window media file is written.
- [x] 1.5 Establish cadence and visibility oracles using timed moving and static fixtures; verify cadence telemetry, no destructive cadence thresholds, supported transient occlusion detection, hover/focus chrome failure, and decoded pointer/click/double-click/drag/scroll visibility. Evidence: `client-observer.test.ts` cadence/stall telemetry, `recorder-core.test.ts` structural health and low-cadence tolerance, and live recording `81d6c936-3a83-437b-a59c-15afbe0c72d7` (2026-12-27).
- [x] 1.6 Freeze synthetic fixtures for media timing, adaptation, path policy, report expiry, process cancellation, and the full-lifecycle multi-session scenario; verify fixtures contain no private desktop data and can run through fake adapters.
- [x] 1.7 Review the four planning artifacts against the frozen evidence, run strict OpenSpec validation when writes are authorized, and commit the foundation inputs; verify each lane checkout contains those contracts and no implementation-completion claim exceeds the recorded evidence.

## 2. Lane A — Client preview observation

Owned paths: `packages/plugin-computer-use-recorder/src/client/**`, `packages/plugin-computer-use-recorder/test/client/**`, and `packages/plugin-computer-use-recorder/docs/preview.md`.

- [x] 2.1 Implement the supported structural preview adapter and opaque target selection; add fixtures verifying accessible-label discovery, duplicate labels, unsupported layouts, missing video/overlay structure, and selection restricted to the invoking session's renderer.
- [x] 2.2 Implement authenticated geometry and health reporting against the frozen protocol; test observer generations, stale reports, session switching, disconnected renderers, and rejection of reports without valid session association.
- [x] 2.3 Implement fixed-geometry monitoring for preview/window movement, resize, zoom, DPI, visibility, and clipping changes; verify each fixture produces the specified invalidation without moving or restyling DSH elements.
- [x] 2.4 Implement supported overlap and chrome checks using layout/stacking evidence as well as hit testing; test dialogs, menus, notifications, other previews, pointer-events-disabled overlays, caption transitions, and focus/hover refusal.
- [x] 2.5 Implement video presentation telemetry and bounded report delivery; test healthy identical frames, 15 fps delivery, stalls, unavailable telemetry, missing leases, and disposal without leaked callbacks or timers.
- [x] 2.6 Document supported DOM structure, session visibility, preview size limits, chrome policy, and fail-closed behavior; verify examples against the Client fixtures and run scoped Markdown checks after edits.

## 3. Lane B — Host lifecycle, WGC capture, media, and storage

Owned paths: `packages/plugin-computer-use-recorder/src/host/control/**`, `src/host/capture/**`, `src/host/media/**`, `src/host/storage/**`, matching `test/{control,capture,media,storage}/**`, and `docs/recording-engine.md` within the package.

- [x] 3.1 Implement the lifecycle tool adapter, owner-derived authorization, idempotent request handling, terminal cache, renderer reservation, and Host concurrency bounds; test foreign IDs, conflicting retries, duplicate starts, shared stop finalization, and capacity rejection without replacing active work.
- [x] 3.2 Implement native-window correlation against the frozen locator interface and Client reports; test ambiguous HWNDs, wrong process identity, stale geometry, unsafe caller-supplied identifiers, DPI transforms, and fixed-crop bounds.
- [x] 3.3 Implement supervised FFmpeg `gfxcapture` with explicit HWND, system cursor excluded, capture border retained, fixed crop, configurable frame-rate timeline (default 24 fps), configured output width×height, and FFV1/Matroska staging; verify command construction and integration fixtures contain no monitor, target-application, screenshot, or full-window-file fallback.
- [x] 3.4 Implement preflight, first-valid-frame admission, rolling structural health checks without destructive cadence gates, health leases, and final health confirmation; test startup black frames, duplicated stale output, low-cadence tolerance, capture stalls, geometry loss, and failure before any successful artifact is returned.
- [x] 3.5 Implement bounded FFmpeg-to-gifski Y4M finalization and the spatial/quality ladder; verify each candidate derives from full lossless staging with unchanged duration and cadence, explicit dimensions, maximum motion quality, and bounded attempts/deadlines.
- [x] 3.6 Implement independent GIF decoding and final byte admission; test configured-frame-period logical timing (including gifski's variable centisecond delay pattern for 24 fps), equivalent identical-frame coalescing, non-looping output, corrupt/truncated media, actual 20,000,000-byte boundaries, visible small feedback fixtures, and no-fit failure without truncation.
- [x] 3.7 Implement workspace-bound staging, metadata serialization, no-replace atomic save, and minimal diagnostics; test traversal, reparse points, collisions, disk exhaustion, metadata exclusions, and preservation of existing artifacts.
- [x] 3.8 Implement cancellation and process-tree cleanup for capture, encoding, turn completion, disposal, and replacement; verify cancellation wins before save commit, late generations cannot publish, and saved artifacts survive later cancel requests.
- [x] 3.9 Implement safe abandoned-staging recovery and cleanup-failure reporting; test active-owner protection, uncertain ownership, locked files, and refusal to delete unrelated directories.
- [x] 3.10 Document lifecycle semantics, resource bounds, timing, adaptation, metadata, and failure behavior; verify documentation against Host fixtures and run scoped Markdown checks.

## 4. Lane C — Runtime assets and lazy workflow

Owned paths: `packages/plugin-computer-use-recorder/src/host/skill.ts`, `src/host/runtime/**`, `native/**`, `assets/**`, `runtime.lock.json`, `test/{skill,runtime}/**`, and `docs/{runtime,workflow}.md` within the package.

- [x] 4.1 Package the read-only PowerShell/Win32 window locator using the frozen interface; verify it only reports approved identity/geometry data, performs no capture or elevation, and handles inaccessible or ambiguous windows without guessing.
- [x] 4.2 Prepare pinned Windows x64 FFmpeg and gifski runtime assets with immutable source/build provenance and digests; verify the actual FFmpeg build includes every required capture/filter/codec feature and the gifski binary supports the selected pipe, sizing, quality, timing, and playback options.
- [ ] 4.3 Include runtime license notices, corresponding-source arrangements, and documented build configuration; verify FFmpeg's actual license obligations and gifski's AGPL-3.0-or-later distribution requirements before runtime publication.
- [x] 4.4 Implement bounded runtime resolution and capability diagnostics; test missing, corrupt, blocked, wrong-architecture, and incompatible binaries, with no PATH fallback, recording-time download, elevation, or installation script.
- [x] 4.5 Implement the lazy `computer-use-recording` skill provider and bundled workflow; test model/user invocation, local override precedence, catalog/body consistency, offline loading, and removal on disable without an always-on prompt.
- [x] 4.6 Document preview preparation, enlargement toward 720 CSS pixels, no hover/focus, no recording consent prompt, same-turn stop/cancel, app-cast cadence dependence, and failure recovery; verify workflow examples use only the single lifecycle tool and do not require recording blocks or screenshot sampling.
- [x] 4.7 Document local artifact review and separately authorized publication; verify examples require authorization before upload, check destination limits, use actual resulting URLs, and report local-only output when publication is unavailable.
- [x] 4.8 Write the sanitized Windows acceptance procedure and unsupported-platform checks; verify coverage includes decoded interaction feedback, continuous timing, crop/DPI cases, source loss, adaptation, runtime availability, and explicit recording of unverified configurations, then run scoped Markdown checks.

## 5. Serial integration tail — composition and cross-lane acceptance

Owned paths: package root manifests/fragment/locale/icon, `packages/plugin-computer-use-recorder/src/host/index.ts`, package integration tests, root TypeScript references and lockfile, `packages/setup/defaults.yml`, `README.md`, `docs/plugins.md`, `docs/install.md`, and all generated output.

- [x] 5.1 Assemble the Host+Client package and registration entrypoint with shared version/engine rules, Client export and loader metadata, lazy skill, and publishable runtime assets; verify package inspection finds every required file and no install-time scripts.
- [x] 5.2 Integrate runtime provenance and any exact-pinned dependencies into the package and lockfile; verify installed execution uses only the packaged qualified binaries and works offline after dependencies are installed.
- [x] 5.3 Add complete enabled recorder defaults and the complete shipped `app-cast` configuration with `frameRate: 30`; verify composition preserves every other specified field, profile override precedence, existing bundle selection, and the plugin fragment's own-package boundary.
- [x] 5.4 Update root TypeScript references, the README plugin row, plugin documentation, and installation guidance; verify Host/Client build discovery and that documentation clearly states Windows-only support, preview limits, the plugin's own resolution/weight/frame-rate/optional-duration settings with no default duration cutoff, setup-wide cadence cost, standalone prerequisites, and rollback behavior.
- [ ] 5.5 Integrate Client and Host against the actual authenticated transport and native locator; execute the full-lifecycle multi-session scenario and verify no foreign disclosure, accidental retargeting, stale publication, duplicate registration, leaked process, or deletion of saved/foreign data.
- [x] 5.6 After source inputs stabilize, run `pnpm build` and `pnpm gen`; inspect generated Host/Client output, plugin patch, setup manifest/patch, and vendored assets, and verify package completeness and `pnpm gen:check` without hand-editing generated files.
- [ ] 5.7 Execute the authorized Windows acceptance matrix with a throwaway profile and sanitized application; record actual OS, architecture, DSH, runtime versions, DPI/zoom, crop results, cadence measurements, decoded pointer/click/double-click/drag/scroll/static feedback, full duration, adaptation, and final byte sizes.
- [ ] 5.8 Verify unsupported environments and blocked prerequisites remain loadable and prompt-free; exercise macOS/Linux/Web/headless and unsupported architecture paths through fixtures, and actual Windows runtime/capture failures through acceptance tests without fallback.
- [x] 5.9 Run touched-file Biome checks, affected Vitest suites, `pnpm verify:changed`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`, `pnpm validate:installer`, and strict OpenSpec validation at the configured pool; record results, verify committed build output has no drift with `pnpm build` and `git diff --exit-code`, and rerun only failures or checks affected by later changes.
- [x] 5.10 Perform the final serial implementation-conformance review against every proposal goal, design decision, and delta requirement/scenario; record code, test, packaging, licensing, documentation, and Windows acceptance evidence, fix discrepancies, and leave all unsupported or unverified claims explicitly incomplete.
- [x] 5.11 Add the recorder's native Configure page for both setup and standalone row keys, with English/Russian labels, width/height/weight/frame-rate/duration inputs, validation, changed-only set and unset operations, Save/Discard and live config refresh; verify with `settings-ui.test.ts`, `client-bundle.test.ts` and strict typecheck.
- [x] 5.12 Expose the volatile Host Config schema and defaults (width 720, height 576, weight 20,000,000 bytes / 20 MB, frame rate 24 fps, max duration empty = no limit; editable width/height even 240–1440, weight 0.1–20 MB, frame rate 10–30, duration positive integer or empty); omit the default duration cutoff, add `-t` only for an explicit limit, allow a call to set a limit when unset or only lower it when configured, and snapshot live settings per recording; verify with 66 config/schema/lifecycle tests and real 720×576 24 fps encoder checks.
- [x] 5.13 Release and live-verify the plugin settings page in the installed DSH profile: `v11.0.0-rc56` installed via `plugin_manager` without restart; Configure page showed 720×576, 20 MB, 24 fps and empty duration; saving 45 applied `maxDurationSeconds: 45` and the next take started with it, clearing restored no limit and the next take used defaults; both decoded at 720×576/24 fps while the preview stayed 360×291.34375 CSS px. Evidence is recorded in `conformance.md`.
- [x] 5.14 Replace the preview-pixel crop with native full DSH window capture at physical pixel size; make output mode `native` by default with fixed width×height as an explicit option, compress only the final GIF, and verify with 67 tests, strict typecheck/build, and a real 1718×1391 native window capture encoded to a readable 1718×1390 GIF at quality 100.
- [x] 5.15 Release `v11.0.0-rc58`, install in the live profile without restart, and verify native full-window DSH capture: the default native take saved 1718×1390 at 24 fps / 9500 ms / 2,295,987 bytes with visibly readable DSH text; switching Output size to Specify resolution saved `outputSizeMode: fixed` and the next take saved 720×576 from native source 1718×1391; restoring native removed the override. Evidence is recorded in `conformance.md`.

## Workflow follow-up

- After implementation review and verification, sync the delta into the main capability specification and archive through the repository OpenSpec workflow.
- Treat release and live-profile rollout as separate authorized work following `docs/releasing.md`.
- Do not infer permission to capture the live desktop, change the live profile, restart Desktop, or publish artifacts from this design-only revision.
