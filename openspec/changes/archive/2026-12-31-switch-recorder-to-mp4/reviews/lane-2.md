# Lane 2 Review — Telegram silent H.264 MP4 sharing and artifact wording

- **Change**: `switch-recorder-to-mp4`
- **Lane**: 2 — Telegram silent H.264 MP4 sharing and artifact wording
- **Reviewer**: `lane2-telegram-review-r7` (preferred Codex via `subagent_codex`, fresh read-only non-author session; no fallback)
- **Session**: `lane2-telegram-review-r7`
- **Reviewed commit**: `8ed026830849c316ba12b6f89fd749429a94bc4a` (lane range `c544f767f20a6e305aa6d72fbc9507ebc5276d4b..8ed026830`)
- **Verdict**: PASS
- **Scope**: tasks 2.1–2.2, Telegram source/tests, working-principles fallback contract/test, telegram-bridge delta spec and design D7.

## Findings and closure

- **Round 1 (`lane2-telegram-review-r1`, 6ab7bd52d)**: FINDINGS — stsd checked only first entry/count consistency; incomplete MP4 structure without mdat accepted. Repaired with full entry parsing/bounds, first-ftyp/single-moov/non-empty-mdat requirements, fixture `mdat`, and negative tests.
- **Round 2 (`lane2-telegram-review-r2`, 18c1834eb)**: FINDINGS — repeated `hdlr`/`stsd` overwrote earlier track data and container hierarchy was not enforced. Repaired with optional per-track handler/codec, explicit context recursion, rejection of duplicate/misplaced boxes, and tests.
- **Round 3/4 (`lane2-telegram-review-r3`/`r4`, 2f287064c/b5dca83c6)**: FINDINGS — wrong-context containers skipped, `dinf` parent wrong, extra track without description accepted, then top-level structural boxes ignored. Repaired with wrong-context rejection, `dinf` only under `minf`, exactly one `vide` track with non-empty description, top-level allowlist (`moov`, `mdat`, `free`, `skip`, `wide` after first `ftyp`), and negative classification/fallback tests.
- **Round 5 (`lane2-telegram-review-r5`, 5f75b1673)**: FINDINGS — repeated nested `mdia`/`minf`/`stbl` accepted. Repaired with per-track container uniqueness counters and tests.
- **Round 6 (`lane2-telegram-review-r6`, 2eea2fd5e)**: FINDINGS — `Buffer.toString('ascii')` masked high bits of fourccs. Repaired by lossless `latin1` decoding for box type, handler and codec, plus `highbit-ftyp.mp4`/`highbit-codec.mp4` classification and `sendDocument` filename tests.
- **Round 7 (`lane2-telegram-review-r7`, 8ed026830)**: **PASS**. Verified tasks 2.1–2.2: GIF behavior unchanged; bounded content-safe classifier accepts only a standalone MP4 with first `ftyp`, unique `moov`, non-empty `mdat`, strict unambiguous hierarchy/uniqueness, exactly one `vide` track with non-empty `avc1`/`avc3` stsd entries and no audio/extra track; all audio/HEVC/AV1/other/malformed/truncated/misplaced/duplicate/extra-track/root-level/duplicate-container/high-bit cases route to `sendDocument`; `.mp4` MIME is `video/mp4`; videos added to tool description, Telegram guidance and working-principles fallback; Telegram prompt is 323/600 UTF-8 bytes; lane boundaries respected; simplification outcome recorded (`reviews/simplification.md`).
- **Method**: static read-only review; reviewer did not run builds/tests or edit files. This is not implementation approval.
