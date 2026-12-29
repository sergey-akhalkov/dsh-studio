# Design

## Context

See `proposal.md` for the motivation. This plan is based on `main` at `0f92a84a0`
(`11.0.0-rc107`) and the pinned upstream renderer `answer-me-with-html` at
`0cb929d89232ab64a70c96620410f026a43b087a` (version 0.6.6).

The installed renderer already supplies everything the approved examples use:

- `template: explorer` gives named architecture levels, node drill-down and sidebar steps;
- `flow` supports nodes, groups, labelled links, `+`, `~` and `-` markers, and the
  Before / Changes / After switch;
- `state` and `er` support change markers; `class` and `sequence` do not;
- `flow` rejects `~` on a relationship, so a changed relationship is removed plus added;
- user themes load from `<AM_HOME>/themes/<name>.json`; the `Design diff` theme maps
  `--ok`/`--warn`/`--err` to green/blue/red, including a blue changed state.

The Explore report and its renderer state stay under `<workspace>/.tmp/answers/`; the
answer-page adapter already requires `AM_HOME=<workspace>/.tmp/answers/.am`,
`AM_NO_UPDATE_CHECK=1`, explicit output and `--no-open`. No upstream or renderer code
change is needed or authorized.

## Goals / Non-Goals

**Goals:**

- Make future Explore reports reproduce the approved native `answer-me-with-html`
  design-document language when the investigation makes it relevant.
- Make the approved `Design diff` palette available reproducibly across workspaces
  without editing the upstream renderer or writing outside the existing scratch home.
- Keep the resulting plan small: one guidance asset, one theme asset, one runtime path
  addition, tests and regenerated outputs.

**Non-Goals:**

- No change to `answer-me-with-html`, Mermaid/PlantUML, a new renderer or a new
  diagram component.
- No change to the report lifecycle, `.tmp/answers/` confinement, Propose/Apply
  storage, approved-prototype handoff or the existing review gates.
- No attempt to turn C4 conventions into a typed model or to add delta markers to
  `class`/`sequence` through CSS, raw HTML/SVG or upstream work.
- No new configuration option, command, always-on prompt section or setup row.

## Approved reference

The owner approved the two example pages without changes and asked to apply the same
approach where relevant. This approval covers the visual and content direction, not
implementation authorization.

- `design/approved/index.html` — approved C4-like explorer example: three levels
  (Context → Internet-shop → Online payment), group boundaries, node drill-down and
  Before / Changes / After on the container level.
- `design/approved/uml.html` — approved UML example: neutral `class` and `sequence`,
  marker-capable `state` and `er`, and the visible warning-token limitation.
- `design/approved/design-diff.json` — the approved theme asset copied unchanged from
  the example renderer home.

Reference revision: `main` `0f92a84a0`, `answer-me-with-html` 0.6.6 (`0cb929d`),
theme `Design diff`, 2026-12-29. The interactive reference was checked in a browser:
all three explorer levels, node drill-down, the return to the first level, the
Before / Changes / After states and the UML examples worked; no page-level horizontal
overflow or console error was found.

## Decisions

### D1. Guidance owns the visual language; native components stay the only mechanism

`explore-context.md` receives one focused design-document bullet (or a compact
sub-section) that applies when the investigation concerns architecture, data or
lifecycle changes. It chooses the smallest useful set of views:

- `explorer` levels named for the context, the system and the changed container;
- `flow` with groups for boundaries and `steps` for role/technology explanations;
- `state` or `er` when change markers are needed;
- neutral `class`/`sequence` when their structure is relevant;
- prose explanations for what is new, changed, reused and removed, plus unsupported
  changes that the native view cannot color.

The guidance explicitly treats C4 as a convention here: groups are boundaries, labels and
steps carry role/technology, and the renderer does not type Person/Container/Component
or check cross-level consistency. It states that changed relationships are a red `-`
plus a green `+`, not a blue `~` link, and that `class`/`sequence` have no markers.
`*` remains static emphasis. No raw HTML/CSS/SVG workaround is allowed for these
diagrams.

This owns only Explore's design-document examples. General answer-page triggers, report
paths, the approved-prototype handoff and delivery guidance remain unchanged.

### D2. Ship the theme as a plugin asset, not as guidance text or a host hook

The approved theme is copied unchanged to
`packages/plugin-openspec/assets/themes/design-diff.json` and added to the plugin's
published `files`. `loadExploreContextGuidance()` resolves the asset in either source or
built layout and appends one runtime line naming its absolute path. `OpenSpecSkills`
uses this complete loader for Explore, so the delivered skill and the rulebook expose
the same guidance. Other workflow skills receive no theme line.

The guidance tells the lead: when a report uses `+`, `~` or `-`, copy the shipped asset
to `<workspace>/.tmp/answers/.am/themes/design-diff.json` after confirming the resolved
destination stays under that renderer home, then select `theme: design-diff`. The theme
is embedded in the rendered HTML. If the copy or renderer rejects the theme, the lead
uses the default theme and states the palette limitation instead of claiming approved
colors.

Alternatives rejected:

- Upstream/component change for delta colors or C4 typing — out of scope and not
  authorized.
- Changing `plugin-answer-page` or adding a copy hook — more moving parts for one
  Explore-only asset; copying is already allowed as renderer state setup.
- Inlining the JSON in the prompt — duplicates the source of truth and invites drift.
- A fork or custom renderer — maintenance burden and the exact work the owner declined.

### D3. Keep the theme warning-token collision visible

`design-diff` maps the existing `--warn` token to blue. That makes `changed` blue but
also colors warning callouts and notes blue. The delta spec and guidance require the
lead to explain that a blue warning callout in this theme is not a change marker and
not to rely on warning color for severity in a marker report. A separate warning
palette would require an upstream token change, which is out of scope. The example
`uml.html` keeps the blue callout as visible evidence of the limitation.

### D4. Tests prove delivery and asset integrity, not model compliance

Tests will assert the guidance clauses, the runtime theme path in the delivered Explore
skill only, the asset's presence in the published file list and its green/blue/red role
tokens. The plan does not add a renderer dependency or an automated visual regression
runner: guidance tests cannot prove a future model follows the conventions.

Implementation therefore adds one bounded final rendered-evidence step from the built
tree. Using the final shipped theme copy and AM 0.6.6, the implementer renders a small
verification report in scratch and captures HTML plus screenshots under `reviews/ui/`,
with commit, viewport, theme and scenario recorded. It exercises explorer levels and
the return path, Before / Changes / After, neutral class/sequence, marker-capable
state/er and the blue warning callout. The independent integration reviewer compares
that evidence with the approved reference; missing or unexplained visual differences
block PASS. This is manual evidence, not a new product surface or renderer.

## Risks / Trade-offs

- **Theme path is machine-specific at runtime.** → Resolve it from the installed
  package in both source and built layouts; never commit the absolute path. Test the
  delivered string and the asset's presence.
- **Blue warnings can be misread as change markers.** → State the collision in
  guidance and documentation; do not use warning color for severity in marker reports.
- **A model may drift from the native-component recipe.** → Keep the instructions
  concrete and short; reference the approved examples; review rendered guidance and
  generated reports through existing gates.
- **`class`/`sequence` cannot show changes.** → Use neutral diagrams only for structure
  and show change semantics in marker-capable views or prose; never imply otherwise.
- **Theme asset drifts from the approved JSON.** → Copy it unchanged, test its role
  tokens and keep `design/approved/design-diff.json` as the reference.

## Migration Plan

No data migration. Publish the plugin package with the new asset and guidance, regenerate
the setup-vendored copy and rebuild `lib/**`. Existing reports keep their embedded HTML
and theme. A renderer without the copied theme falls back as described in D2. Rollback
is removing the guidance bullet, asset, path line and regenerated outputs; no user data
or upstream state changes.
