# Integration Review

- **Change**: `explore-am-design-docs`
- **Reviewers**: preferred `subagent_codex`, fresh read-only non-author sessions
  `codex-integration-review` (round 1) and `codex-integration-rereview` (round 2); author is `lead`
- **Base**: merged `origin/main` `f6d9707f3` at `c5d695b97`
- **Implementation commit**: `847ad905524362e480cfbfe9292bc4cb1efb4660`
- **Current reviewed commit**: `30a653eec9e93334fe4e604ef746cc6e166f3665`
- **Verdict**: PASS (subject-level; PR preconditions remain below)

## Findings and closure

Round 1 at `5b0bb1567` returned one blocking gap: `Theme installation is unavailable` requires the
palette limitation in the reply, but guidance allowed it "in the report or reply". A model could
have reported only inside HTML and satisfied guidance while failing the delta scenario. The
conformance row was incorrectly marked `met`.

Repair commit `847ad9055` changes guidance to require `state the palette limitation in the reply
while preserving the chat answer and the report if it is otherwise valid`, adds assertions that
reject the old wording and accept the new wording, and regenerates the vendored guidance. The
final rendered evidence was refreshed in `e9ec626a3`; lane 1 re-review returned PASS and review
records were refreshed in `30a653eec`.

The fresh read-only re-review confirmed the gap is closed and found no new blocking gap. It
verified all delta requirements/scenarios, proposal goals and design decisions D1–D4 have
justified `met` evidence; the shared loader/Explore-only delivery, compiled/vendored parity and
tests are intact; all 14 final screenshots show explorer levels and return, Before / Changes /
After, neutral class/sequence, marker-capable state/ER and the blue warning callout; the rendered
HTML differs from the approved reference only by generation time; the theme SHA-256 matches in
approved, plugin and vendored copies; the approved reference is unchanged; and no renderer,
upstream, dependency, configuration or out-of-scope change exists.

## Full gate and pre-PR conditions

The gate record is current for the code tree: all change-scope checks on pinned DSH `0.4.0-rc.1`
pass, including 663 affected tests, composition and installer. Two external failures remain
outside this Change's implementation and do not block the subject PASS, but block PR readiness:

1. The default `validate:installer` validator currently resolves newly published DSH `0.4.0-rc.2`
   and fails because the composed profile lacks `@deepseek-ai/dsh-subagent-codex`; the Change does
   not modify DSH pins, installer or registry bundle lists. It must be resolved on the current base
   before publishing.
2. `pnpm verify:changed` triggers the repository's auto-update pretypecheck hook, which attempted
   a DSH `rc.2` update and failed on pnpm; those out-of-scope edits were reverted and the exact
   constituent checks passed directly without hooks. The standard wrapper must succeed on the
   current base before PR.

Also required before PR: this record and `reviews/gif-evidence.md` committed; owner authorization
to publish; fetch the fresh target branch, update the working branch, resolve conflicts, rerun
required checks and renew integration review if code, guidance or base changed, and confirm no
merge conflicts. This subject PASS is not authorization to publish or merge. Reviewers did not
rerun tests, builds or browser interactions and reported that limit; files remained read-only.
