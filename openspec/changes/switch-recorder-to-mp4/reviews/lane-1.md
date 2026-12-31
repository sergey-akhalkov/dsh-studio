# Lane 1 Review — Recorder MP4/H.264

- **Change**: `switch-recorder-to-mp4`
- **Lane**: 1 — recorder MP4/H.264 output, validation, runtime and settings
- **Reviewer**: `lane1-recorder-review-r3` (preferred Codex via `subagent_codex`, fresh read-only non-author session; no fallback)
- **Session**: `lane1-recorder-review-r3`
- **Reviewed commit**: `c4d9aa4e4a9c50606ec98b1d7ef344a324ee697f` (evidence/context commit `c544f767f20a6e305aa6d72fbc9507ebc5276d4b`)
- **Verdict**: PASS
- **Scope**: tasks 1.1–1.6, lane diff from `adfe6810eb71ddd07eb67453a596f8c88a61438d` to `c544f767f20a6e305aa6d72fbc9507ebc5276d4b`, recorder source/tests/docs/runtime, proposal/design/computer-use-recording delta spec, Windows acceptance evidence.

## Findings and closure

- **Round 1 — reviewer `lane1-recorder-review` (commit 5a24ad46b)**: FINDINGS. (1) mandatory `ftyp` check missing — repaired in `Parser`/admission/publication plus negative parser and publish tests. (2) decoder diagnostic rejection too narrow and only tail scanned — repaired with full-stream scanner flag and test. (3) missing real packaged-FFmpeg corrupt-payload test and manager-level master-removal failure test — added real corrupted `mdat` acceptance and `master_cleanup_failed` manager test. (4) lane range mixed with lanes 2–3 — history rebuilt into clean lane commits. Closed in re-review.
- **Round 2 — reviewer `lane1-recorder-review-rereview` (commit 16d774ed7)**: FINDINGS. (1) chunk scanner still trimmed before checking every byte — repaired with `DecoderDiagnosticScanner` checking `window + text` before trimming, regression test added; `evaluateDecodeResult` rejects scanner flag even on exit code 0. (2) bounded simplification results missing from task lines — recorded in `reviews/simplification.md` for all tasks 1.1–1.5 because task-line text is plan-digest-bound; accepted. Closed in round 3.
- **Round 3 — reviewer `lane1-recorder-review-r3` (commit c4d9aa4e4)**: **PASS**. Verified tasks 1.1–1.6 implemented: libx264 slow CRF 18/20/22 High profile yuv420p with explicit bt709/iec61966-2-1/tv tags, setsar, no audio, faststart, configured fps and trim; MP4 box parser (including mandatory `ftyp`) and strict decode validation; schema v2 `recording.mp4`/`video/mp4`/`h264`/frames/crf; ordered validation → metadata → owned `capture.mkv` deletion → atomic publication with failure path; gifski code/license/asset/config removed and `gifskiPath` rejected; updated settings/tool/skill/docs/SKILL chroma and master note; Windows acceptance with colored light/dark fixture, real packaged FFmpeg corrupt-payload rejection, 1:1 stage-vs-MP4 crops and master-removal/final-directory checks. No executable GIF/gifski fallback remains in lane-1 handwritten paths. Lane boundaries respected. Optional note: acceptance markdown numbers now synchronized to the final JSON (`12,281` bytes, SSIM `0.998124`).
- **Addendum after PASS**: `7c1ca3449` (runtime fixture env value made relative to satisfy `validate:repo`) was reviewed PASS by fresh Codex `lane1-recorder-review-r4`; `d6d991c48` is README table-row whitespace formatting only, verified by the full lint/gate and integration review.
- **Method**: static read-only review; reviewer did not run builds/tests or modify files. Acceptance images were visually inspected by the reviewer. This is not implementation approval.
