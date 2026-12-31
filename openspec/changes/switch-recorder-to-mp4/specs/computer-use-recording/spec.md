# Spec Delta

## MODIFIED Requirements

### Requirement: Stable and unobscured presentation

The preview SHALL remain visible, unobscured by DSH UI, and geometrically stable throughout recording. The DSH window SHALL remain visible and unminimized. Caption/close chrome MUST remain hidden. Violations SHALL fail the recording without publishing a partial video.

#### Scenario: Preview moves or resizes

- **WHEN** the preview or DSH window moves, resizes, changes display scaling, or changes zoom during capture
- **THEN** capture terminates with a geometry failure
- **AND** no final video is published

#### Scenario: DSH interface covers the picture

- **WHEN** a dialog, menu, notification, another preview, or an unsupported layer covers the selected picture
- **THEN** the recording fails and unpublished media is discarded

#### Scenario: Hover or focus reveals chrome

- **WHEN** panel hover or focus reveals caption or close chrome
- **THEN** start is refused or an active recording fails
- **AND** no successful video includes that chrome

#### Scenario: Preview becomes hidden

- **WHEN** the preview is dismissed, the renderer becomes hidden, or DSH is minimized
- **THEN** recording fails without retargeting or publishing partial coverage

### Requirement: Visible interaction feedback

Saved videos SHALL preserve the DSH pointer and interaction feedback visible in the selected preview, including movement, single/double clicks, drag, scroll-related feedback, and reduced-motion/static presentation. Encoding and spatial adaptation MUST NOT intentionally replace these with reconstructed cues or remove their visible meaning.

#### Scenario: Pointer and click demonstration

- **WHEN** the preview shows pointer travel, a single click, and a double click during recording
- **THEN** independently decoded video playback visibly preserves those distinct events in order

#### Scenario: Drag and scroll demonstration

- **WHEN** the preview shows a drag and scroll-related pointer/content feedback
- **THEN** decoded playback preserves the visible movement and feedback

#### Scenario: Reduced-motion presentation

- **WHEN** DSH presents static or reduced-motion interaction feedback
- **THEN** decoded playback preserves that presentation without inventing motion

### Requirement: In-plugin recorder settings

The plugin SHALL expose a Configure page in Plugins for setup and standalone rows. It SHALL edit output mode (native window size or fixed), fixed width/height (even 240–1440, default 720×576), max bytes (default 20 MB), frame rate (default 24 fps) and optional max duration (empty default = no limit). Saving SHALL persist changed fields for new recordings without restart and reject invalid values; clearing duration SHALL unset it.

#### Scenario: Defaults shown in the plugin settings

- **WHEN** the recorder plugin page opens without saved overrides
- **THEN** output mode is native window size, the fixed fallback fields show width 720 and height 576, weight 20 MB and frame rate 24 fps
- **AND** the maximum duration field is empty

#### Scenario: Changed settings apply to the next take

- **WHEN** the user saves valid changed mode, fixed width/height, weight, frame rate or duration
- **THEN** only changed fields are written to the row config
- **AND** the next recording uses native window pixels or the fixed dimensions, byte cap, frame rate and optional duration limit

#### Scenario: Native window mode is selected

- **WHEN** output mode is native window size
- **THEN** the fixed width and height fields are disabled and ignored
- **AND** the next take records the whole DSH window at its real pixel size, with only the final MP4/H.264 compression allowed to adapt dimensions or quality to fit the byte cap

#### Scenario: Saved duration is cleared

- **WHEN** the user clears a saved maximum duration and saves
- **THEN** the row config unsets `maxDurationSeconds`
- **AND** subsequent recordings have no duration limit unless a call supplies one

#### Scenario: Invalid settings are not saved

- **WHEN** fixed-mode width or height is odd/out of range, weight is outside 0.1–20 MB, frame rate is outside 10–30 fps, or duration is non-empty and not a positive integer
- **THEN** the page reports the field error and does not call mutate

#### Scenario: Settings terminology names the video output

- **WHEN** the Configure page renders labels, hints, validation messages or its output note
- **THEN** it describes the saved MP4/H.264 video output and does not call the artifact a GIF

### Requirement: Configurable continuous playback

A successful recording SHALL preserve the complete admitted start-to-stop interval on the configured logical timeline (default 24 fps, range 10–30) with frame periods of 1000/fps ms. It MUST NOT use screenshot polling, omit pauses, accelerate playback, or lower the configured frame rate. MP4 presentation timestamps SHALL preserve the same logical timeline; identical holds may be coalesced only when decoded playback retains it.

#### Scenario: Actions span several calls

- **WHEN** Computer Use actions and pauses occur across several calls within an active recording
- **THEN** capture remains continuous between those calls
- **AND** playback retains their elapsed intervals

#### Scenario: Successful timing validation

- **WHEN** a saved MP4 is independently decoded
- **THEN** changing content follows the configured fps logical timeline
- **AND** playback duration matches the admitted recording interval within one configured frame period

#### Scenario: Source stalls

- **WHEN** presentation dips below the configured frame rate or has a presentation gap
- **THEN** an already admitted recording is not destroyed by the dip
- **AND** encoding continues on the constant configured fps logical timeline

### Requirement: Hard output-size cap with spatial adaptation

Every saved video SHALL be at most 20,000,000 bytes and within any lower admitted byte limit. The recorder SHALL adapt spatial quality and, only if the quality range is exhausted, dimensions, while preserving the target proportions, duration, cadence, and visible feedback. It MUST NOT truncate or accelerate a recording to fit.

#### Scenario: Initial encoding exceeds the cap

- **WHEN** the first complete candidate is too large
- **THEN** the recorder tries bounded higher-CRF candidates at the current dimensions first and only then lower-resolution candidates from the full recording
- **AND** all candidates retain the original timeline

#### Scenario: A candidate fits

- **WHEN** a complete candidate passes independent decoding and measured byte-size checks
- **THEN** only that validated candidate can be saved

#### Scenario: No acceptable candidate fits

- **WHEN** no candidate fits within the quality floor and processing bounds
- **THEN** the recorder reports failure
- **AND** it returns no oversized or shortened video

### Requirement: Cancellation and owned cleanup

Cancellation, turn completion, agent disposal, and plugin disposal SHALL terminate unfinished owned work and prevent late publication. Capture-health failure SHALL also clean up unpublished data. Cleanup MUST preserve saved artifacts, other owners' data, and unrelated profile/workspace files.

#### Scenario: Cancellation during encoding

- **WHEN** the owner cancels before the final save commits
- **THEN** pending capture and encoding stop
- **AND** late completion cannot publish an artifact

#### Scenario: Cancellation after save

- **WHEN** the owner cancels an already saved recording
- **THEN** the recorder reports already saved
- **AND** the MP4 video and metadata remain intact

#### Scenario: Plugin replacement

- **WHEN** the recorder is disabled or replaced with unfinished work
- **THEN** its owned processes, observers, registrations, and timers are released
- **AND** the replacement cannot accept stale completion from the old instance

#### Scenario: Cleanup cannot finish

- **WHEN** an owned staging file cannot be removed
- **THEN** cleanup failure is reported with its owned location
- **AND** cleanup does not expand to unrelated directories

### Requirement: Safe local output and minimal metadata

Successful output SHALL be a single-play `recording.mp4` (H.264/AVC High profile, 8-bit 4:2:0, no audio) and versioned `recording.json` under `.dsh/design/recordings/<id>/` in the invoking workspace. Saving MUST be no-overwrite and validated before publication. The lossless `capture.mkv` MUST be deleted before publication; if deletion fails, no successful artifact is reported. Metadata SHALL describe media properties without persisting titles, native handles, session text, or absolute machine paths.

#### Scenario: Successful local save

- **WHEN** finalization succeeds
- **THEN** the tool returns full local paths, dimensions, size, duration, cadence, and adaptation information
- **AND** metadata identifies `wgc-dsh-window` as the capture method

#### Scenario: Lossless master is removed

- **WHEN** finalization and MP4 validation succeed
- **THEN** the owned `capture.mkv` is deleted before the atomic publish
- **AND** the saved directory contains only `recording.mp4` and `recording.json`

#### Scenario: Lossless master cannot be removed

- **WHEN** the owned `capture.mkv` cannot be deleted before publication
- **THEN** publication fails with its owned location reported
- **AND** no successful artifact is reported

#### Scenario: Previous recordings stay untouched

- **WHEN** recordings saved before this change exist in the workspace
- **THEN** they remain unchanged and readable

#### Scenario: Unsafe destination

- **WHEN** workspace context is missing or the destination redirects through an unsafe link or reparse point
- **THEN** recording is refused without writing outside the authorized workspace

#### Scenario: Save fails

- **WHEN** a collision, disk failure, or final write failure prevents saving
- **THEN** no successful artifact is reported
- **AND** existing files remain unchanged

### Requirement: Packaged runtime availability

Supported recording SHALL use pinned, packaged capture and encoding runtimes without a recording-time download or PATH dependency. Missing, corrupt, blocked, or incompatible runtimes SHALL produce unavailable diagnostics without preventing the plugin from loading.

#### Scenario: Installed operation is offline

- **WHEN** all required package assets are installed and network access is absent
- **THEN** supported recording and skill loading require no network access

#### Scenario: Capture support is missing

- **WHEN** the packaged runtime lacks the required window-capture capability
- **THEN** start reports runtime unavailable
- **AND** it does not use screenshots or another capture source

#### Scenario: Encoding support is missing

- **WHEN** the packaged FFmpeg lacks the `libx264` encoder or the MP4 muxer
- **THEN** start reports runtime unavailable
- **AND** it does not fall back to another encoder, download, PATH executable or GIF output
