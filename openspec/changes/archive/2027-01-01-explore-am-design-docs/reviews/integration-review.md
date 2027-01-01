# Integration Review

- **Change**: `explore-am-design-docs`
- **Reviewers**: preferred `subagent_codex`, fresh read-only non-author sessions
  `codex-integration-review` (round 1), `codex-integration-rereview` (round 2) and
  `codex-integration-base-review` (fresh-base round 3); author is `lead`
- **Base**: fresh `origin/main` `a26fed6f0` (`v11.0.0-rc112`) merged at `0d8a19735`; earlier
  planning base was `f6d9707f3` merged at `c5d695b97`
- **Implementation commit**: `847ad905524362e480cfbfe9292bc4cb1efb4660`
- **Current reviewed commit**: `7c79ae9ae89b2d3a29353f79c52a539448be50cc`
- **Verdict**: PASS (subject-level; release conditions below)

## Findings and closure

Round 1 at `5b0bb1567` returned one blocking gap: `Theme installation is unavailable` required
the palette limitation in the reply, but guidance allowed it "in the report or reply". A model
could have reported only inside HTML and satisfied guidance while failing the delta scenario. The
conformance row was incorrectly marked `met`.

Repair commit `847ad9055` changes guidance to require `state the palette limitation in the reply
while preserving the chat answer and the report if it is otherwise valid`, adds assertions that
reject the old wording and accept the new wording, and regenerates vendored guidance. Final
rendered evidence was refreshed in `e9ec626a3`; lane 1 re-review returned PASS and review records
were refreshed in `30a653eec`.

Round 2 re-review confirmed the gap is closed and found no new blocking gap. It verified all delta
requirements/scenarios, proposal goals and design decisions D1–D4 have justified `met` evidence;
shared loader/Explore-only delivery, compiled/vendored parity and tests are intact; all 14 final
screenshots show explorer levels and return, Before / Changes / After, neutral class/sequence,
marker-capable state/ER and the blue warning callout; rendered HTML differs from the approved
reference only by generation time; theme hashes match in approved, plugin and vendored copies;
approved reference is unchanged; and no renderer, upstream, dependency, configuration or
out-of-scope change exists.

## Fresh-base re-review

`main` later advanced to `a26fed6f0` (`v11.0.0-rc112`, including `b273a459d` remote-agents
settings). The branch merged fresh `origin/main` cleanly at `0d8a19735`; only package manifest
versions auto-merged and no change-scope files needed conflict resolution. Full-gate evidence was
refreshed in `7c79ae9ae`. The fresh read-only round 3 reviewer confirmed the merge introduced no
conflict resolution or unexpected changes, the diff remains limited to this Change, approved
reference and final evidence remain valid, and all delta requirements/goals/decisions remain
`met`.

Fresh-base checks recorded in `reviews/full-gate.md`: typecheck, lint, build, gen check,
validate:repo, affected tests (25 files / 663 tests), composition, pinned installer and the
standard wrapper `DSH_SKIP_UPDATE=1 pnpm verify:changed` all pass. Repository CI run `52581847779`
for `v11.0.0-rc112` passed DSH `0.4.0-rc.2` validation including the installer step; the local
`rc.2` installer failure appears environment-specific. The owner explicitly authorized a direct
release to `main` without a PR.

## Release conditions

This PASS is valid for the owner-authorized direct release without a PR, subject to the normal
release procedure:

1. Prepare the next shared version from fresh `main`, run the guarded static release checks, stage
   and verify the prepared tree, then commit and push directly to `main`; keep the pinned DSH
   runtime unchanged as part of this release.
2. Confirm CI is green, the version tag and GitHub Release are created, and the published market
   index points at the released version.
3. Run `pnpm dogfood`, back up the profile files, apply the released setup in-process through
   `plugin_manager` `install_bundle` with the released commit spec, and verify the installed
   version and bundle selection. Never restart/reload or run `install.ps1` from a hosted shell.
4. Leave spec sync and archive to the owner. The original PR task is superseded by the owner's
   direct-release instruction and is not required.

This subject PASS is not by itself publication; the release steps above are required.
