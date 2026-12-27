# OpenSpec

[OpenSpec](https://github.com/Fission-AI/OpenSpec) is an AI-native system for spec-driven development:
a change proposal carries its proposal, spec deltas, design, and tasks, and the skills walk the agent
from proposal to implementation, spec sync, and archive. Upstream is MIT licensed, copyright (c) 2024
OpenSpec Contributors.

`@dsh-studio/plugin-openspec` packages the six core OpenSpec skills for DeepSeek Harness together
with plugin-owned delivery guidance and an always-on change-delegation pointer. The `openspec` CLI is
a machine prerequisite, and the setup never installs, pins, or vendors it.

## What the plugin ships

The catalog lists six on-demand skills, so every session of the profile can use the workflow without
copying files into a project:

- `openspec-propose` — create a change proposal with all its planning artifacts in one step.
- `openspec-explore` — think through an idea before it becomes a change proposal.
- `openspec-apply-change` — implement a change proposal's tasks.
- `openspec-update-change` — revise an existing proposal's planning artifacts.
- `openspec-sync-specs` — merge a proposal's spec updates into the main specs.
- `openspec-archive-change` — archive a finished change proposal.

The propose, update-change, and apply-change bodies append the plugin-owned delivery guidance from
`assets/guidance/delivery-guidance.md` before the adapter note. It is the single source for generic
OpenSpec execution: scope and consent, first-use and failure/recovery interface criteria,
author/reviewer independence, model spec review before human handoff, executable task shape and lane
review tasks, durable Markdown review records, final conformance and the full gate, integration
review, GIF evidence and the PR task. `openspec-sync-specs` and `openspec-archive-change` add no
guidance of their own, and project `openspec/config.yaml` carries only repository facts, language and
artifact rules. `openspec-explore` carries its own addendum instead, described below.

The full skill bodies load only when the model or a user invokes one; the catalog carries the
descriptions. The plugin writes no files. It registers one always-on prompt section,
`dsh-studio:change-delegation` (order 130): a short pointer for OpenSpec change work that names lead
authorship, independent fresh-session review, Codex research or review, secret redaction and
suspension. The section is on by default, and the row option `alwaysOn: false` disables it while
keeping the six skills. The plugin has no other configuration. A project or user skill with the same
name wins over the packaged one, which is why stale local copies must be removed as described below.

## Explore handoff

`openspec-explore` carries a second plugin-owned addendum,
`packages/plugin-openspec/assets/guidance/explore-handoff.md`, loaded only with that skill. Unless
the user has suspended delegation, it overrides "The Stance" and "Planning a Change" for the first
substantive answer; every other explore guardrail still applies, so explore still never implements.

- A pure fact lookup is answered directly.
- A substantive question starts a read-only, text-only `subagent_codex` with the redacted request
  verbatim in its original language plus an evidence pack. `Facts` holds workspace-verifiable claims
  anchored to `path:line-line`, a command with its observable output, or a quote; `Constraints` is
  sourced; `Open questions` holds questions only. Unverifiable claims, analysis, recommendations,
  preferences, rankings, option comparisons, and proposed designs stay out. The child writes
  nothing.
- The returned Codex answer appears verbatim under one line naming Codex, followed by separately
  identified lead commentary and the report link. The 2-3 line limit applies only to that lead
  commentary and link, not to the quotation or its attribution. Follow-ups start a fresh
  `subagent_codex` call carrying the prior answer and the new request, because the native Codex tool
  executes one task per call and has no continuation.
- While answer pages are active, the lead produces one self-contained HTML report with
  `answer-me-with-html` for each substantive investigation, including when the reply contains
  delegated research. An explicit page or visual explanation request overrides automatic exclusions.
  Without one, fact lookups, unchanged minor clarifications (even when explaining a flow or state
  sequence), plain-text-only requests, and suspended pages stay in text and leave existing reports
  untouched; an explicit request still updates the existing path without resuming automatic pages.
  The report separates findings, proposals, and open questions and is the lead's work, not Codex's.
- Every message to the child replaces credentials, tokens, keys, and other secrets with synthetic
  markers, including a secret first supplied in a follow-up; the selected model names each redaction
  without repeating the value (raw exposure to the child is disclosure).
- `stop change delegation` or `normal mode` ends `subagent_codex` use for the session; the report
  policy still applies. `stop answer pages` independently suspends automatic
  pages — including new Explore investigations and updates to existing reports — for the rest of the
  session; an explicit one-off page request still renders that reply without resuming automatic
  pages. If Codex fails or is unavailable, the lead reports the failure in one line and answers as
  itself in the user's language, without attributing the answer or report to Codex. These fallback
  and visual-report rules apply even with `alwaysOn: false`.
- Before writing any report, the lead checks that the resolved `answer-me-with-html` supplies a
  compatible offline adapter policy covering offline rendering, workspace-confined writes, and
  bounded Explore prototypes. Project and user skill precedence is preserved. With the compatible
  installed skill, the lead uses its standard renderer via `scripts/am.mjs`; a local override or a
  missing/incompatible policy is never bypassed by calling another renderer directly. If the
  skill is missing, incompatible, or the runtime is unsupported, or rendering fails after the
  permitted retries, the lead preserves the chat answer, writes no report, states that no report was
  produced, leaves an existing report unchanged, and omits missing or stale links and cards.
- As a narrow Explore exception, the lead may write only the report draft, rendered HTML, and
  renderer state under `<workspace>/.tmp/answers/` without separate confirmation. The Codex child
  writes nothing, including those temporary files. Neither agent implements the proposal, installs
  dependencies, or edits project source, configuration, application data, or OpenSpec artifacts for a
  report; all other Explore restrictions remain.
- When a proposed interface, interaction, state transition, or visible outcome benefits from a
  demonstration, the report includes a clearly labelled illustrative prototype matched to the
  project's layout, controls, typography, colors, and interaction patterns, using synthetic data,
  hardcoded manually navigable states, animated transitions, and background states shown without
  execution. It is labelled as proposed behavior using demonstration data, distinct from existing
  features. Architecture, refactoring, or internal APIs without meaningful user-visible behavior use
  diagrams or text with no prototype.
- Where possible, the lead opens the report, checks readability, clipping, overlap, controls,
  transitions, and return paths, and compares its appearance with project references. Detected
  display or interaction defects are corrected in the draft, re-rendered at the same path, and
  rechecked before presentation. If inspection is unavailable or a defect remains
  unresolved/uncheckable, the lead prefers a verified static storyboard, discloses defects and
  limits, and never presents a known defective or unchecked result as verified.
- The lead keeps one report path per investigation. Material refinements or explicit page requests
  for the same investigation update the draft and prototype at the existing paths, repeat checks,
  and never create a second report. Minor clarifications and suspended automatic pages leave the
  artifacts untouched unless a page is explicitly requested; separate investigations use distinct
  slugs. A failed refinement leaves the old report unchanged, preserves the updated chat answer,
  states that no updated report was produced, and omits stale links and cards.

### Live acceptance cases

Run these in a throwaway profile or dev host, never the live Desktop profile, and record the observed
result or environmental limitation in the change's acceptance evidence:

1. **User-facing interaction.** Ask a substantive Explore question that proposes a new visible
   interaction. Confirm one offline report under `.tmp/answers/`, a prototype matching the project's
   visual patterns, forward and return paths, a visibly labelled synthetic demonstration, complete
   Codex quotation with separate lead commentary and matching card/link, and sanitized draft and
   embedded `#am-source`.
2. **Internal architecture investigation.** Ask about an internal architecture or refactoring with no
   meaningful user-visible outcome. Confirm the report uses diagrams or text and omits the interface
   prototype.
3. **Material refinement.** Change a constraint in the same investigation. Confirm the existing
   draft and HTML are updated at the same path, the affected prototype states are rechecked, and no
   second report is created.
4. **Same flow clarification, without and with an explicit HTML request.** With automatic pages
   active and an existing report, ask to repeat the proposed state sequence without changing the
   proposal. Confirm a text-only reply and unchanged draft and HTML. Repeat the request explicitly
   asking for HTML; confirm rendering, renewed checks, and presentation at the same path without a
   second report.
5. **Suspension independence.** Say `stop answer pages` and continue with a substantive change and a
   new substantive investigation in the same session; confirm automatic pages, reports, refinements,
   and new investigations stay suppressed, while an explicit one-off page request still renders
   without resuming automatic pages. Confirm `stop change delegation` or `normal mode` leaves the
   visual-report policy active.
6. **Disabled Answer Page plugin and incompatible local override.** Repeat a substantive
   investigation and a refinement with a previous report first when the plugin is disabled and the
   skill is unavailable, then with a same-name project or user skill lacking the compatible adapter
   policy. Confirm local precedence, no report writes, preserved chat answer, an explicit statement
   that no report was produced, and no missing or stale link or card; the previous report stays
   unchanged.
7. **Unavailable or defective inspection.** Exercise unavailable interactive inspection, rendering
   failure, and a working prototype with a clipped final-state label. Confirm correction and renewed
   inspection, or the documented verified static-storyboard fallback and disclosure of unresolved
   defects; never confirm a known defective result as verified or present a missing or stale report.

## Prerequisite: the OpenSpec CLI

`openspec` must be on the PATH of the Harness process. Install the release the skills are pinned to:

```sh
npm install -g @fission-ai/openspec@1.15.0
openspec --version
```

Without the CLI, the Harness still starts and the catalog still lists the skills; the first command
fails with a "command not found" error, and the skill's adapter note repeats the install command. A
different CLI release can run the same skill text, but its command surface may drift; this repository
refreshes the skills through a release, never at runtime.

## Specs live in each workspace

The skills keep OpenSpec's project-local model: the nearest `openspec/` root in the workspace owns
its specs and changes. This setup has no global or shared spec root.

- First use in a workspace: run `openspec init --tools none` at the workspace root. That creates
  `openspec/specs`, `openspec/changes`, and `openspec/config.yaml` without installing skills into the
  project.
- Do not run the skill-installing init variant: the skills are already global, and project copies
  shadow the packaged set and drift on every OpenSpec update.
- A workspace that ran the skill-installing init before adopting this bundle has
  `.dsh/skills/openspec-*`. After installing the bundle and restarting the Harness once (so the
  recomposed profile mounts the new row), delete those directories:

```powershell
Remove-Item -Recurse -Force .dsh\skills\openspec-*
```

```sh
rm -rf .dsh/skills/openspec-*
```

After that the six names resolve to the packaged definitions and the workspace root remains the only
per-project state.

## Install

The plugin is part of the full setup bundle, so `install.ps1` or installing `@dsh-studio/setup` from
Discover enables it. To install only this plugin, use its own entry in Discover, or install a
commit-pinned git specification with the application fully quit:

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-openspec"
```

Use either the full setup or the individual plugin for this package, never both: installing both
mounts the same row twice. Restart DeepSeek Harness after installing so the profile recomposes with
the new row.

## Provenance and updates

The six skill files are generated by the pinned OpenSpec release and committed with their MIT license
and `openspec.lock.json`, which records the upstream repository, version, tag, commit, npm tarball
integrity, generator command and profile, every skill's description, size, and SHA-256, and the
license hash. An offline test verifies those bytes.

The delivery-guidance and explore-handoff addenda
(`packages/plugin-openspec/assets/guidance/delivery-guidance.md` and
`packages/plugin-openspec/assets/guidance/explore-handoff.md`) live outside `assets/openspec`, so
`pnpm openspec:update` regenerates only the pinned set and leaves the addenda in place. The upstream
files and the lock remain the only pinned content.

Refreshing is a repository release step, not a runtime fetch:

```sh
pnpm openspec:update --version X.Y.Z
pnpm gen
pnpm build
pnpm test
```

Review the generated asset and lock diff, then follow [docs/releasing.md](releasing.md). The running
plugin never replaces or extends its vendored upstream content; the delivery-guidance and explore-handoff
addenda are plugin-owned and sit outside the pinned set.

## Remove the plugin

Disable the row in the profile's own `cordis.patch.yml`:

```yaml
- id: dsh-studio-openspec
  disabled: true
```

or uninstall the plugin bundle. The workspace `openspec/` root and its content stay in place.
