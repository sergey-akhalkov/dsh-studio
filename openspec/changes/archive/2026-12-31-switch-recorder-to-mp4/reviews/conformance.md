# Conformance — switch-recorder-to-mp4

- **Final implementation tree (merged rc.3 base)**: `a7b11bed88e9e7b1d21fd85944548a558afe068e` plus review/evidence commits; lane commits `c4d9aa4e4` (lane 1), `8ed026830` (lane 2), `9505d33a0` (lane 3); integration repair commits `9621ea341`, `e09d61e2f`, `0a49ee794`, `1fc573f63ced7b5c9ff822ca89ce77dbcb446326` (reviewed PASS), then regenerated outputs and refreshed Windows acceptance evidence.
- **Scope of this record**: every delta requirement and scenario, proposal goal, design decision D1–D9, lane reviews, seam pass and full-gate evidence.

## Seam pass (task 4.2)

Bounded pass over the merged diff: no duplicate mechanisms, state or adapters were found beyond the recorded lane simplifications. The Telegram bounded MP4 walker is intentionally separate from the recorder walker (different plugins, independent validation scopes), and the recorder has one box walker/one decode validator/one `removeLosslessMaster` helper. The integration review's F1–F4 findings were repaired in the recorder lane and re-reviewed PASS (`lane1-recorder-fixes-review-r4`); no repo-wide restructuring. Result: **no safe simplification beyond `reviews/simplification.md`**.

## Delta requirements — `computer-use-recording`

| Requirement / scenario | Code | Checks / evidence | Status |
|---|---|---|---|
| Stable and unobscured presentation — preview moves/resizes; DSH UI covers; hover/focus chrome; preview hidden | `recording.ts` `#tick`/`#finalize` geometry & health checks; capture pipeline unchanged | `recorder-core.test.ts` geometry loss, preview health, session switch, cancellation tests; `preview.ts` tests | met |
| Visible interaction feedback — pointer/click; drag/scroll; reduced-motion | WGC capture unchanged in `media.ts:buildCaptureArgs`; MP4 encoder preserves frames | Interaction feedback (clicks/drag/scroll) is inherited from unchanged capture code and the recorder's earlier capture/observer evidence, not from the new WinForms colored fixture; the acceptance fixture verifies legibility/color of moving frames in the MP4 (`windows-acceptance.test.ts`, `reviews/ui/recorder-acceptance-*.png`), full recorder suite | met |
| In-plugin recorder settings — defaults; changed settings next take; native mode; duration cleared; invalid values; terminology names video | `src/host/config.ts`; `src/client/index.tsx` EN/RU; `src/client/settings.ts` | `settings-ui.test.ts` (defaults, change, native/fixed, clear duration, invalid values, video/MP4/no-GIF wording, plus full-page rendered EN and RU settings with all hints, note and localized validation errors); `recorder-core.test.ts` live settings | met |
| Configurable continuous playback — actions across calls; timing validation; source stalls | `recording.ts` timeline; `media.ts:buildMp4Args` exact fps/trim; `decodeMp4` timing check | `recorder-core.test.ts` trim/duration/cadence; `windows-acceptance.test.ts` 20 frames/2000 ms; `media-encoder.test.ts` timing rejection | met |
| Hard output-size cap with spatial adaptation — initial exceeds cap; candidate fits; no acceptable candidate | `media.ts:candidateLadder` CRF 18/20/22 before scale ladder; `NativeEncoder.encode` byte cap/parse/decode | `media-encoder.test.ts` exact 20,000,000 accepted/20,000,001 rejected, CRF-first order; `mp4-validation.test.ts` wrong codec/audio/duration/truncation/corrupt rejection | met |
| Cancellation and owned cleanup — cancel during encoding; after save; plugin replacement; cleanup failure | `recording.ts` cancel/finalize/fail/dispose; `media.ts` abortable encoder/decode/inspect; `process.ts` abort; `storage.ts` rollback/`removeLosslessMaster`/`discardPublished` | `recorder-core.test.ts` deferred encoder cancel waits settlement, inspectStage cancel, encoder/decode abort signal, late-publication cancel rollback and failed-rollback `publication_cleanup_failed` with owned path, pre-cancelled two-record dispose, plugin replacement, saved MP4+metadata intact, `master_cleanup_failed`; `media-process.test.ts`/`process.test.ts` wait for close after abort/timeout; `storage.test.ts` owned master deletion and rollback; `windows-acceptance.test.ts` | met |
| Safe local output and minimal metadata — successful save; master removed; master removal fails; old recordings untouched; unsafe destination; save fails | `storage.ts` `recording.mp4` paths, `recordings` `removeLosslessMaster`, atomic publish, parent-chain checks before prepare and recovery, owner marker cleanup failure; `recording.ts` schema-2 metadata | `storage.test.ts` schema/old/malformed/failure, redirected parent and marker failure, rollback; `recorder-core.test.ts` legacy GIF untouched, schema-2 metadata, recovery refusal on redirected parent, final dir has only MP4+JSON; `windows-acceptance.test.ts` final dir listing | met |
| Packaged runtime availability — offline; capture support missing; encoding support missing | `runtime.ts` gfxcapture + libx264 + mp4 muxer qualification; gifski removed | `runtime.test.ts` qualification acceptance/rejections, packaged cache, missing/corrupt assets, no fallback; `recorder-core.test.ts` availability | met |

Unchanged recorder requirements (default-enabled bundle, unsupported platform/restricted capture refusal, no prompts, visible target, native capture, cadence gates, lifecycle tool, bounded resources, ownership/concurrency, lazy skill, publication separate) remain covered by the full recorder suite and unchanged code; the delta spec did not change them.

## Delta requirements — `telegram-bridge`

| Requirement / scenario | Code | Checks / evidence | Status |
|---|---|---|---|
| Agent artifact sharing — GIF stays animation; silent H.264 MP4 animation; MP4 with audio/other codec document; HTML document; source refused; leader change | `telegram-client.ts:sendFile`; `media.ts:isSilentH264Mp4/isAnimationUpload`; `mesh/connector.ts` MIME; `file-share-tool.ts` description | `telegram-client.test.ts` GIF + silent MP4 animation and audio/HEVC/AV1/malformed/duplicate/misplaced/extra-track/root/duplicate-container/high-bit document cases with filenames; `media.test.ts` classifier; `mesh-connector.test.ts` `.mp4` MIME; `file-share-tool.test.ts` | met |
| Agent artifact prompt guidance — active prompt names videos; no runtime no section; budget ≤600 bytes | `guidance.ts`; `file-share-tool.ts` description | `prompt-guidance.test.ts` tokens including `video`, 323/600 bytes; `telegram-client.test.ts` description | met |
| Fallback contract artifact rule | `packages/plugin-working-principles/assets/working-principles/contract.md` | `packages/plugin-working-principles/test/prompt.test.ts` videos in artifact list; budget test | met |

## Delta requirements — `openspec-delivery-flow`

| Requirement / scenario | Code/guidance | Checks / evidence | Status |
|---|---|---|---|
| REMOVED Final GIF evidence → ADDED Final motion evidence — visible behavior; destination requires GIF; no visible behavior; local path not attachment | `packages/plugin-openspec/assets/guidance/delivery-guidance.md` step 4; `src/host/rulebook.ts` strings | `rulebook.test.ts` motion-evidence notes; `skill-provider.test.ts` first-time-user audit, single-play H.264 MP4, GIF only if destination requires, no-visible-behavior statement, local-path rule; guidance 11771/11776 bytes; this change's final motion evidence `reviews/ui/recorder-motion.md` / `recorder-motion.mp4` (task 4.6) | met |
| MODIFIED Final serial task group and conformance — all lanes ready; conformance coverage | Guidance/rulebook serial group wording; this change's tasks 4.2–4.4 | `skill-provider.test.ts`/`rulebook.test.ts`; conformance mapping here | met |
| MODIFIED Integration review before PR — gate; conformance gap; code changes after PASS | Guidance integration-review step; review record `reviews/integration-review.md` | `skill-provider.test.ts` guidance assertions; task 4.5 independent review `integration-review-mp4-r2` PASS at `c5cf8e0e` | met |
| MODIFIED Final PR task — PR review; merge separate; branch refreshed before PR | Guidance PR step; tasks 4.7 | rulebook/skill-provider assertions; implementation PR [#132](https://github.com/sergey-akhalkov/dsh-studio/pull/132) open on refreshed `main` (behind 0), `mergeable: MERGEABLE`, motion MP4 attached, delivery record updated | met |

## Proposal goals

| Goal | Evidence | Status |
|---|---|---|
| MP4/H.264 primary output (libx264 slow CRF 18, High, yuv420p, configured fps, no audio, +faststart) | D1–D4; `media.ts`; `media-encoder.test.ts`; `recorder-core.test.ts`; `windows-acceptance.test.ts` | met |
| Preserve capture/ownership/bounds; final encoding only changes | capture code unchanged; recorder suite 35 tests; full check | met |
| Size cap/timeline with CRF-first adaptation | D2–D3; `media-encoder.test.ts`; `mp4-validation.test.ts` | met |
| Publish only `recording.mp4` + `recording.json`; remove master | D4–D5; `storage.test.ts`; `recorder-core.test.ts`; acceptance | met |
| Telegram MP4 animation vs document classification and wording | D7; lane 2 PASS; `telegram-client.test.ts`; `media.test.ts`; `mesh-connector.test.ts`; prompt tests | met |
| OpenSpec delivery flow uses motion evidence | D8; lane 3 PASS; `rulebook.test.ts`; `skill-provider.test.ts`; `budget.test.ts` | met |
| Terminology-only Configure copy, no new UI controls | D9; `settings-ui.test.ts`; docs/SKILL; acceptance | met |

## Design decisions D1–D9

- **D1 MP4/H.264 parameters**: `packages/plugin-computer-use-recorder/src/host/media.ts` `buildMp4Args`; tests `media-encoder.test.ts` assert libx264/preset slow/CRF/High/yuv420p/bt709/iec61966-2-1/tv/setsar/fps/scale/no audio/faststart/trim; acceptance 480×320 H.264 MP4. **met**.
- **D2 CRF-first ladder**: `candidateLadder` + `NativeEncoder.encode`; `media-encoder.test.ts` order; `recorder-core.test.ts` ladder assertions. **met**.
- **D3 validation without ffprobe**: `parseMp4` box walker (`ftyp`, `moov`, unique `avc1`/`avc3`, no audio, dimensions/duration), `DecoderDiagnosticScanner`, `decodeMp4` with `-xerror -err_detect explode`, `evaluateDecodeResult`; `mp4-validation.test.ts` 8 tests; `windows-acceptance.test.ts` corrupt `mdat` rejection. **met**.
- **D4 schema v2/output**: `contracts.ts` `schemaVersion: 2`, `artifact`, `mimeType`, `codec`, `frames`, `crf`; `recording.ts` output; `storage.ts` paths; tests. **met**.
- **D5 master removal/publication order**: `recording.ts` validation → `writeMetadata` → `removeLosslessMaster` → `publishRecording`; cancellation checks and rollback; `storage.ts` helpers; `storage.test.ts`, `recorder-core.test.ts` late-publication and cleanup-failure tests; acceptance final dir listing. **met**.
- **D6 runtime/config**: `runtime.ts` only FFmpeg + libx264/mp4 qualification; removal of gifski asset/license/provenance/config/env; `config.ts` rejects `gifskiPath`; `runtime.test.ts`. **met**.
- **D7 Telegram**: `media.ts` strict bounded classifier; `telegram-client.ts` animation/document; `mesh/connector.ts` MIME; `file-share-tool.ts`/`guidance.ts`/working-principles wording; tests; lane 2 PASS. **met**.
- **D8 OpenSpec delivery wording**: guidance step 4 + rulebook strings + tests; guidance 11771/11776; lane 3 PASS. **met**.
- **D9 settings/skill/docs**: `client/index.tsx`, `locale/en.json`, `tools.ts`, `SKILL.md`, `package.json`, `docs/recording-engine.md`, `docs/workflow.md`, `README.md`; `settings-ui.test.ts` video wording plus full-page rendered EN/RU hints/note/errors; SKILL chroma/master note; docs. **met**.

## Lane reviews

- Lane 1: `reviews/lane-1.md` — PASS by `lane1-recorder-review-r3` at `c4d9aa4e4`; test-path addendum PASS by `lane1-recorder-review-r4` at `7c1ca3449`; README formatting follow-up `d6d991c48` verified by gate/integration; integration-repair rounds resolved by `lane1-recorder-fixes-review-r4` PASS at `1fc573f63`.
- Lane 2: `reviews/lane-2.md` — PASS by `lane2-telegram-review-r7` at `8ed026830`.
- Lane 3: `reviews/lane-3.md` — PASS by `lane3-guidance-review-r2` at `9505d33a0`.

## Verification and gate evidence

- Recorder narrow tests on the repaired tree: `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-computer-use-recorder/test --retry=0` — 15 files passed, 1 opt-in file skipped; 100 passed, 2 skipped; `windows-acceptance` 2/2 passed with `DSH_RECORDER_ACCEPTANCE=1` (refreshed evidence below).
- Telegram / OpenSpec / working-principles: package suites passed (49 files / 880 tests earlier); after Telegram classifier repairs media 7, telegram-client 13, mesh-connector 20 passed; after lane 3 wording repair rulebook 10, skill-provider 21, budget 4 passed; full check below confirms final tree.
- Full check on repaired merged tree (recorder source `1fc573f63`, generated outputs `52db15be2`, merged rc.3 base `a7b11bed8`): `DSH_SKIP_UPDATE=1 pnpm check` — exit 0; `Test Files 344 passed | 1 skipped (345)`, `Tests 4400 passed | 5 skipped (4405)`; typecheck, lint, build included.
- `DSH_SKIP_UPDATE=1 pnpm verify:changed` on the repaired final tree — exit 0; `Test Files 73 passed | 1 skipped (74)`, `Tests 1139 passed | 2 skipped (1141)`. (An earlier pre-repair run hit the known timing flake in unrelated `mesh-emergency-hub.test.ts` (`not the active Hub; current owner is laptop`); it passed 9/9 in isolation and the rerun was green.)
- `DSH_SKIP_UPDATE=1 pnpm gen:check` — exit 0, 999 generated files match; `DSH_SKIP_UPDATE=1 pnpm validate:repo` — exit 0, 2484 files scanned, no problems; `git diff --exit-code` — exit 0; `openspec validate --specs` — exit 0, 33 passed (pre-existing long-requirement warnings only).
- Windows acceptance evidence: `reviews/ui/recorder-acceptance.json` and `reviews/ui/recorder-mp4-acceptance.md` — rebuilt tree at `1fc573f63`: 480×320, 10 fps, 20 frames, 2000 ms, 12,117 bytes, SSIM 0.998205, colored text legible at 1:1, master removed, final dir `recording.json` + `recording.mp4`, corrupt `mdat` rejected by real packaged FFmpeg.
- Final motion evidence on the integration PASS tree (`c5cf8e0e`): `reviews/ui/recorder-motion.md`, `recorder-motion.mp4`, `recorder-motion.json`, stills `recorder-motion-configure.png`, `recorder-motion-saved-settings.png`, `recorder-motion-result.png`; live Configure page rendered by the final Client bundle in the web-dev host (dark theme, 1264×852, sidebar collapsed, no unrelated session content), frame rate change saved with "Saving…"/"Saved." feedback, and saved MP4 result played; artifact 303,068 bytes, H.264, 20 fps, 320 frames, 16,000 ms, no audio, SHA-256 recorded; inspected frames showed no visible defects. Saved result artifact `recorder-demo.mp4` is 12,875 bytes, 480×320, 20 frames, 2,000 ms.
