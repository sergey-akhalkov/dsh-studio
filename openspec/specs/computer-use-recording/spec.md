# computer-use-recording Specification

## Purpose
Enable agents to save continuous, smooth recordings of their session's visible DSH preview, including interaction feedback, as bounded local MP4/H.264 motion evidence for review and separately authorized publication.

Prepared by Codex as a design-only delta. Its requirements describe future behavior and do not claim implementation or verification.

## Requirements

### Requirement: Default-enabled packaged recorder

The setup SHALL include an enabled recorder bundle and locally available on-demand guidance. Enabling the bundle MUST NOT start recording. Installation SHALL require no recorder install-time scripts or manual media-tool installation.

#### Scenario: Setup is installed

- **WHEN** the setup is installed with its dependencies
- **THEN** the recorder tool and skill are discoverable
- **AND** no recording starts merely because the bundle is enabled

#### Scenario: Computer Use is absent

- **WHEN** the profile has no usable Computer Use preview
- **THEN** the recorder remains loadable and reports capture unavailable
- **AND** it does not install or select a Computer Use provider

### Requirement: Windows Desktop availability

Recording SHALL be available only in qualified Windows x64 Desktop environments. Unsupported platforms, incompatible preview layouts, and missing capture prerequisites SHALL produce actionable unavailable results without prompts, runtime installation, or capture fallback.

#### Scenario: Unsupported environment

- **WHEN** recording is requested on macOS, Linux, Windows ARM64, Web-only, or a headless Host
- **THEN** it reports unsupported
- **AND** it starts no capture process

#### Scenario: Desktop capture is restricted

- **WHEN** the DSH window cannot be captured under existing OS and application policy
- **THEN** recording reports unavailable
- **AND** it requests no new grant and selects no alternative source

### Requirement: No additional recording permission prompts

Recording SHALL use the already available preview and existing authority. It MUST NOT display a recording consent question, capture picker, or new OS/application permission request. It MUST NOT bypass existing Computer Use or file policy.

#### Scenario: Prerequisites are satisfied

- **WHEN** the owner starts an eligible recording
- **THEN** it starts without a recording-specific confirmation dialog

#### Scenario: Existing authority is insufficient

- **WHEN** the required preview or destination is unavailable under existing authority
- **THEN** the recorder refuses with a diagnostic
- **AND** it does not prompt, elevate, change grants, or rewrite the profile

### Requirement: Visible invoking-session target

The recorder SHALL select only an eligible preview visibly belonging to the invoking session in an authenticated Desktop renderer. An optional target selector SHALL disambiguate visible previews. Uncertain session, renderer, or native-window association MUST fail closed.

#### Scenario: One eligible preview

- **WHEN** start omits a target and exactly one eligible preview belongs to the invoking session
- **THEN** that preview is selected

#### Scenario: Several eligible previews

- **WHEN** start omits a target or supplies a label matching several eligible previews
- **THEN** it reports that a target selector is required
- **AND** it captures nothing

#### Scenario: Invoking session is not displayed

- **WHEN** the Desktop renderer displays another session
- **THEN** the invoking session cannot record that renderer's preview

#### Scenario: Native window mapping is ambiguous

- **WHEN** several DSH windows cannot be uniquely associated with the invoking renderer
- **THEN** recording is unavailable rather than selecting the first match

### Requirement: Capture the DSH window natively

The recorder SHALL continuously capture the visible DSH Desktop window client area at its native physical pixel dimensions, including the DSH interface, chat/sidebars, preview and interaction overlays. The preview SHALL validate the target and health. No display, target-application, direct-video-stream, or screenshot fallback is permitted.

#### Scenario: Successful native capture

- **WHEN** an eligible preview is recorded
- **THEN** decoded output shows the visible DSH window content and interaction feedback at native window pixel dimensions
- **AND** the raw capture is not upscaled from the smaller preview panel

#### Scenario: Window mapping cannot be verified

- **WHEN** window bounds, preview containment, clipping, or coordinate conversion cannot be verified
- **THEN** recording is refused without a capture artifact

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

### Requirement: Configured preview cadence without destructive gates

The setup SHALL configure the existing preview to 30 fps through complete owner defaults while preserving profile override precedence. The recorder SHALL default its output timeline to 24 fps and allow 10–30 fps. Presentation cadence SHALL be measured for status and metadata, but low cadence, presentation gaps or missing cadence telemetry MUST NOT make a preview ineligible, abort an active take or fail finalization.

#### Scenario: Default setup configuration

- **WHEN** setup defaults apply without a profile override
- **THEN** preview capture is configured to 30 fps
- **AND** its other specified lifetime and connection settings retain their documented defaults

#### Scenario: Profile retains 15 fps or presentation dips

- **WHEN** the effective preview produces only 15 fps
- **OR** presentation in a running session dips or has a gap
- **THEN** the preview remains eligible and an active recording continues
- **AND** the output timeline remains at the configured frame rate (24 fps by default)

#### Scenario: Cadence cannot be measured

- **WHEN** required presentation telemetry is unavailable or inconclusive
- **THEN** status reports cadence as unmeasured
- **AND** eligibility and finalization still depend on preview presence, visibility, chrome/occlusion, streaming and geometry, not on a cadence threshold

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

### Requirement: One lifecycle tool with idempotent operations

The recorder SHALL expose one lifecycle tool with start, status, stop, and cancel. Status SHALL distinguish starting, recording, finalizing, saved, failed, and cancelled. Repeated requests SHALL not create duplicate capture or finalization while their owner-scoped results are retained.

#### Scenario: Start becomes active

- **WHEN** start passes target, health, cadence, and first-frame checks
- **THEN** it returns the recording ID, actual start time, and active state

#### Scenario: Start is retried

- **WHEN** the owner repeats start with the same request ID and arguments
- **THEN** it receives the existing operation or result without another capture

#### Scenario: Request ID conflicts

- **WHEN** an existing request ID is reused with different arguments
- **THEN** the request fails without modifying its original recording

#### Scenario: Stop is repeated

- **WHEN** the owner repeats stop during or after finalization
- **THEN** it joins the same finalization or receives its retained terminal result
- **AND** no second artifact is created

### Requirement: Bounded recording resources

The recorder SHALL bound concurrency, staging, dimensions, queues, attempts and deadlines, but SHALL NOT apply a default duration cutoff. Defaults SHALL include unset `maxDurationSeconds` (no limit), native window output size, 24 fps, 20,000,000 bytes and two Host-wide recordings. A set `maxDurationSeconds` SHALL be a positive integer; a call MAY set one when none is configured or lower it. Any exhausted active bound SHALL fail without partial success.

#### Scenario: Invalid request limits

- **WHEN** a request raises a configured byte or duration limit, supplies a non-positive limit, or exceeds a hard bound
- **THEN** it is rejected before capture

#### Scenario: No duration limit is configured

- **WHEN** `maxDurationSeconds` is empty and the call supplies no duration limit
- **THEN** recording continues until explicit stop, preview loss, or another resource bound
- **AND** no 30- or 60-second cutoff fails the take

#### Scenario: Duration is exhausted

- **WHEN** an explicit configured or per-call duration limit is reached before stop
- **THEN** recording fails without saving an automatically shortened demonstration

#### Scenario: Processing cannot keep up

- **WHEN** capture or processing exceeds its queue, storage, or deadline bound
- **THEN** work terminates with a resource failure
- **AND** the recorder does not grow an unbounded queue or lower playback cadence

### Requirement: Session ownership and concurrency isolation

Ownership SHALL derive from the invoking session and agent. Foreign owners MUST NOT inspect or control a recording through its ID. Each owner and Desktop renderer SHALL have at most one unfinished recording. Concurrent recordings SHALL require independently verified renderer/window mappings.

#### Scenario: Foreign identifier

- **WHEN** another session or agent requests status, stop, or cancel for a known recording ID
- **THEN** access is denied without revealing its target or state

#### Scenario: Independent recordings

- **WHEN** two owners record through distinct verified Desktop windows and one cancels
- **THEN** the other recording and its data remain unaffected

#### Scenario: Capacity or renderer is occupied

- **WHEN** a new recording exceeds capacity or reuses an occupied renderer
- **THEN** admission fails without replacing an existing recording

#### Scenario: Displayed session changes

- **WHEN** the selected renderer switches away from the owning session
- **THEN** its recording fails without following the newly displayed session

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

### Requirement: Lazy recording guidance

The recorder SHALL advertise the model- and user-invocable `computer-use-recording` skill and load its full body only on invocation. Guidance SHALL cover preview preparation, lifecycle, limitations, output review, and separately authorized publication. The plugin MUST NOT add an always-on prompt.

#### Scenario: Skill is not invoked

- **WHEN** a session starts without invoking the skill
- **THEN** only its catalog entry is available
- **AND** its full instructions are absent from the prompt

#### Scenario: Skill is invoked

- **WHEN** the skill is invoked
- **THEN** it loads locally and explains preview visibility, enlargement, stable geometry, cadence, and same-turn stop/cancel handling

#### Scenario: Recorder is disabled

- **WHEN** the recorder row is disabled
- **THEN** its tool and skill are unregistered and its observations stop

### Requirement: Recording and publication remain separate

Saving SHALL perform no upload, commit, release, or PR modification. Publication SHALL require separate authorization for the intended destination and an available upload mechanism. Without them, the workflow SHALL return local artifacts and report publication as pending.

#### Scenario: Local evidence only

- **WHEN** a recording is saved without publication authorization
- **THEN** it remains local and no remote write occurs

#### Scenario: Authorized publication

- **WHEN** publication is authorized and a suitable mechanism exists
- **THEN** the workflow reviews the artifact and checks destination constraints before upload
- **AND** it references only the actual resulting URL

#### Scenario: Publication is unavailable

- **WHEN** the destination rejects the file or no authorized upload mechanism exists
- **THEN** the workflow reports the limitation and returns the local paths
- **AND** it does not invent an attachment URL
