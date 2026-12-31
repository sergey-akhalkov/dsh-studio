# Bounded simplification results

Task lines in `tasks.md` are part of the reviewed plan digest, so their text is not edited during Apply (only checkbox bytes change). The bounded simplification result for each behavior task is recorded here instead.

- **1.1** Removed the old gifski/Y4M/`parseGif` encoder path instead of keeping a compatibility encoder; one packaged-FFmpeg encoder remains. No safe further simplification beyond the removal.
- **1.2** One dependency-free MP4 box walker and one strict decode validator serve candidate admission; no ffprobe or second media tool was added. Decoder stderr scanning is one incremental scanner class shared by the process path. No safe further simplification.
- **1.3** One `removeLosslessMaster` helper is shared by the manager, storage tests and Windows acceptance; no duplicate deletion paths. Metadata and publish validation remain single-source. No safe further simplification.
- **1.4** Removed gifski code, license, provenance entry, config option and env override rather than deprecating them; the runtime resolves and qualifies one FFmpeg binary. No safe further simplification.
- **1.5** Terminology-only copy change on the existing Configure page; no new controls, states or options were added. Tests assert the new video/MP4 wording and preserved defaults. No safe simplification beyond removing obsolete GIF wording.
- **1.6** Extended the existing disposable Windows acceptance test and fixture with colored text panels, lossless-stage crops, strict decode and publication/master checks instead of adding a second harness. No safe further simplification.
- **2.1** One bounded box walker in Telegram `media.ts` is shared by `isSilentH264Mp4` and `isAnimationUpload`; GIF path is unchanged and MP4 falls back to a document on any non-silent/non-H.264/truncated input. No safe further simplification.
- **2.2** Shared wording update only; `.mp4` MIME is one connector ternary; Telegram prompt stayed within 600 bytes and fallback contract within budget. No safe further simplification.
- **3.1** Wording-only update of delivery guidance and rulebook strings; no new guidance section or file was added and the delivery guidance stayed at 11770/11776 bytes. No safe further simplification.
