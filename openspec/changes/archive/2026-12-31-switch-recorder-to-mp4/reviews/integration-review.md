# Integration Review — switch-recorder-to-mp4

- **Reviewer**: `integration-review-mp4-r2` (fresh read-only non-author Codex session via `subagent_codex`; no fallback)
- **Reviewed commit**: `c5cf8e0eaa3e5f637de56cc32ed71cc0a253b273`
- **Base**: plan merge `1a653d0e21e0ec5a05c3d491553605d8a97cad46`; merged rc.3 `a7b11bed88e9e7b1d21fd85944548a558afe068e`
- **Verdict**: **PASS** — no blocking findings for task 4.5; no optional findings.
- **Method**: static read-only review of plan, three delta specs, the combined diff, sources, tests, generated outputs and acceptance images; reviewer did not run builds/tests or edit files.

## Earlier findings and closure

The prior integration review (`integration-review-mp4` at `7ff109f4c`) returned four findings; all were repaired in the recorder lane and verified by `lane1-recorder-fixes-review-r4` PASS at `1fc573f63`:

- **F1**: cancellation now stops inspection/encode/decode processes and waits for process close; all active records are pre-cancelled before awaiting; late publication is rolled back; rollback failure is preserved as `publication_cleanup_failed` with the owned path and cleanup entry.
- **F2**: `.owner.json` removal errors other than absence block publication with the owned marker path.
- **F3**: destination parent chain is checked before directory creation and before abandoned-staging recovery; non-ENOENT inspection failures are reported.
- **F4**: full-page rendered EN and RU settings components cover all hints, the note and localized validation errors with no `mutate` call.

## Requirement matrix (15 requirements / 54 scenarios)

Each verdict applies to every scenario of that requirement.

| Requirement | Verdict | Evidence |
|---|---|---|
| Stable and unobscured presentation | met | geometry/health checks in `recording.ts`, `preview.ts`, observer tests; capture unchanged |
| Visible interaction feedback | met | unchanged capture pipeline preserves frames/fps; interaction feedback inherited from prior capture/observer evidence; WinForms fixture verifies MP4 legibility/color of moving frames |
| In-plugin recorder settings | met | config/settings model tests plus full rendered EN/RU component tree with hints, note, localized errors |
| Configurable continuous playback | met | continuous capture, exact fps/trim/timing validation; 20 frames / 2000 ms acceptance |
| Hard output-size cap with spatial adaptation | met | CRF-first ladder, size boundary tests 20,000,000/20,000,001, structural/decode rejection |
| Cancellation and owned cleanup | met | abort signals, close-wait process tests, inspect/encode/decode cancellation, pre-cancel dispose, late-publication rollback and failure visibility, master cleanup |
| Safe local output and minimal metadata | met | schema v2, ordered validation → metadata → master removal → publish, parent/marker checks, collision and recovery tests, acceptance final dir |
| Packaged runtime availability | met | packaged FFmpeg `gfxcapture`/`libx264`/`mp4` qualification; gifski runtime removed |
| Telegram artifact sharing | met | bounded silent H.264 classifier, animation/document routing, connector MIME, refusal/lease tests |
| Telegram prompt guidance | met | active runtime guidance and tool description name videos; prompt budget tests (323/600 bytes) |
| Fallback contract artifact rule | met | working-principles contract lists videos with tests and budget |
| Final motion evidence workflow | met | guidance/rulebook/tests require H.264 MP4, GIF only where destination requires, no-visible-behavior exception, local path not attachment |
| Final serial task group and conformance | met | tasks 4.1–4.7 sequencing, lane records, conformance and full gate |
| Integration review before PR | met | independent gate, gap blocks PASS, code/base change invalidates PASS |
| Final PR handoff | met | guidance and task 4.7 require refresh, reruns on change, current motion evidence and confirmed attachment (PR pending task 4.7) |

## Goals and decisions

Proposal goals and design decisions D1–D9 match the implementation: H.264 parameters, CRF-first adaptation, structural and strict decode validation, schema-2 contract, master removal with ownership-protected publication, FFmpeg-only runtime, Telegram classification, motion-evidence wording and terminology-only settings copy. No blocking contradictions or unapproved scope were found. Remaining GIF mentions are legacy, Telegram GIF support, the allowed destination exception, or separately planned spec sync/archive.

## Evidence boundaries

- Component-rendered EN/RU tests use mocked React/JSX and verify tree/behavior, not browser geometry or actual DSH layout; the live Configure audit and final motion video are recorded under task 4.6.
- The WinForms fixture and stage/MP4 crops do not replace the live DMT audit; task 4.6 records that audit and the saved-MP4 result on the post-PASS tree.
- Static review; gate, acceptance and test results are those recorded by the author in `reviews/conformance.md` and were not independently re-run by this reviewer.

Tasks 4.6 and 4.7 remain open after this review. Any code, merge or base change after this HEAD requires a new integration PASS.
