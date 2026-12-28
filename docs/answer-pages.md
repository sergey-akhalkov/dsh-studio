# Answer pages

[answer-me-with-html](https://github.com/QingYunA/answer-me-with-html) is a third-party skill plus a
single bundled Node CLI that turns a compact Markdown draft into one self-contained HTML page. The
model writes only the content; the CLI owns layout, diagrams, colours, and dark mode, except for the
bounded Explore prototype exception below. Upstream reports 4,893 -> 612 output tokens on the same
nine pages, because a page does not spend tokens on SVG coordinates, CSS, or tags
([benchmark](https://github.com/QingYunA/answer-me-with-html/blob/main/bench/README.md)).

The native `answer-me-with-html` bundle is installed separately and owns that skill and renderer.
`@dsh-studio/plugin-answer-page` is the thin DeepSeek Harness adapter over it. The upstream project is
MIT licensed, copyright (c) 2026 Answer me with HTML contributors, maintained by QingYunA.

## What the plugin adds

Two prompt contributions:

- **A short always-on trigger section.** `dsh-studio:answer-page` (order 140) is a system-prompt
  section, so a session receives it before the reply is composed without loading a skill. It decides
  when the answer takes a page; the render flow stays in the skill.
- **An adapter over the installed skill.** `answer-me-with-html` stays in the agent skill catalog with
  this repository's DSH description. Loading it reads the installed upstream `SKILL.md`, appends the
  DeepSeek Harness policy note, and points the skill's resource base at the installed upstream skill
  directory so its own `scripts/am.mjs` and `references/` resolve. The adapter rank is 550: it shadows
  the bundled upstream candidate at 600, while a project or user skill at 500 still wins.

The package ships no upstream bytes, renderer, tool, or Client half. The native bundle keeps its
`SKILL.md`, `scripts/am.mjs`, references, and licenses under its own package; the CLI runs only when
the skill is invoked. If that bundle is absent, the adapter lists no skill. The adapter makes no
network request and executes no code at installation.

The installer pins the native bundle by commit in `dsh.json` → `installBundles.git` and in
`install.ps1` → `$GitBundles`, and selects it before `@dsh-studio/setup`. The checked-out pin is
answer-me-with-html `0.6.6` at commit
`0cb929d89232ab64a70c96620410f026a43b087a`. Keeping it a separate profile package means upstream owns
its skill provider, renderer, references, licenses, and dependencies.

## When a page is produced

The always-on section sets the trigger before the reply is composed, and the adapter note repeats the
same policy in the loaded skill. The decision order is:

1. An explicit request for a page or visual explanation is honored for that reply, even when an
   automatic exclusion would keep the answer in text. It applies to that reply and does not resume
   automatic pages for the session. For an existing Explore report, it renders at the existing report
   path and repeats the verification checks. A plain-text-only request stays in chat.
2. Without an explicit page request, Explore's text-only rules override automatic triggers. A minor
   Explore clarification that leaves the proposal unchanged, including one that restates an existing
   flow or sequence of state transitions, stays in text and neither creates nor updates a report.
   Fact lookups, suspended pages, and plain-text requests also stay in text.
3. Otherwise the agent loads `answer-me-with-html` and renders one page when the reply explains a
   flow, architecture, request path, comparison of three or more options, hierarchy, ranked findings,
   or a state machine — even when the user did not ask. For an Explore investigation, the lead agent
   also renders one report for each eligible substantive investigation even when it falls outside
   those ordinary complexity shapes.

Automatic pages are skipped for small talk, a one-line fact, a code-change reply that is only a diff,
an internal delegated report returned to a parent agent, a minor Explore clarification that leaves
the proposal unchanged, and a request for plain text. A child agent returning research to its parent
produces text only and renders nothing; the lead agent owns the report for its user-facing reply,
including when that reply builds on delegated research.

"stop answer pages" suspends automatic pages for the rest of the session, including automatic Explore
reports and refinements; an explicit page request still renders that reply and does not resume
automatic pages. The section is a deployment trigger with exclusions, not the upstream always-on
mode: the `[answer-me-with-html always-on]` reminder stays disabled, and a video is rendered only
when the user asks for one.

When an Explore reply includes Codex collaboration, the chat presents the complete usable Codex draft
verbatim beneath one line naming Codex, followed by the lead agent's separately identified merged
proposal, the adopted material Codex ideas, and the report link. The 2-3 line reply limit applies only
to the lead agent's own commentary; required verbatim drafts and their attribution are outside that
limit. The report distinguishes verified evidence, Codex's draft contribution, the lead's merged
proposal, and open questions, and is never attributed to Codex.

## Where the page goes

Every render stays inside the session workspace:

- draft: `<workspace>/.tmp/answers/<slug>.md`;
- page: `<workspace>/.tmp/answers/<slug>.html`;
- CLI data directory: `AM_HOME=<workspace>/.tmp/answers/.am`;
- `AM_NO_UPDATE_CHECK=1`, `-o <workspace>/.tmp/answers/<slug>.html`, and `--no-open` on every call.

The loaded adapter text makes this flow authoritative over the installed upstream body, which documents a
stdin heredoc and a `~/.answer-me-with-html` default for other hosts.

The draft is rendered by its file path, never through stdin. The CLI copies a stdin draft into its
data directory when the render has warnings; a draft passed as a file is never copied, so nothing can
land outside the workspace. `-o` writes the page in place, and the CLI's own state, themes, and caches
stay under `AM_HOME`. Rerendering after a fix reuses the same `-o` path; `--replace` applies only to
pages the CLI wrote into its own data directory.

After applicable checks and defect handling, the agent calls `present` with the absolute page path
and ends the reply with a Markdown link to the same path, which opens the Document Preview panel. The
lead agent's own commentary stays within 2-3 lines and does not repeat the page content; required
verbatim quotations and their attribution stay outside that limit.

An invalid draft is reported with the offending line and a correct example; the agent edits the
workspace draft and retries, at most twice. If the render still fails, or Node.js is missing or older
than 20, the agent preserves the chat answer, says that no page was produced, and omits any report
link or presentation card. It never presents a missing or stale report, and a failed refinement
leaves the existing report unchanged instead of presenting it as current.

For an Explore investigation, an eligible material refinement or an explicit page request reuses the
same draft and output paths, updates the relevant content, and repeats the verification checks; a
separate investigation gets a distinct available slug. Minor clarifications and suspended automatic
pages leave existing artifacts untouched unless the user explicitly requests a page.

Before writing any requested or automatic report, the agent checks that the resolved
`answer-me-with-html` skill supplies a compatible offline adapter policy covering offline rendering,
workspace-confined writes, and the bounded Explore prototype exception. Project and user skills keep
precedence over the adapter. If the skill is missing or the resolved skill lacks that policy,
the agent respects that skill, does not invoke the installed renderer directly, writes no report
artifacts, preserves the chat answer, states that no report was produced, and omits any missing or
stale report link or presentation card; a previous report from the same investigation is not
presented as current. The Explore context guidance owns the same fallback, so it applies even when
the adapter policy never loads.

## Bounded Explore prototypes

Standard panels, diagrams, tables, and text remain the default for every report. For an Explore
report, when a proposed user-visible interaction needs project-specific controls or states that
those components cannot express, the adapter permits one bounded `html` fence in the Markdown draft
containing illustrative markup and CSS. It is the only exception to the hand-written HTML and CSS
ban; the surrounding page layout and manually authored SVG coordinates remain forbidden, and the
bundled renderer still produces one self-contained offline HTML file.

Explore guidance requires prototyping through `huashu-design` for relevant visible surfaces: the
lead first captures the current interface with `computer-use`, then produces several distinct
prototype versions faithful to the captured layout and style as scratch files under
`.tmp/answers/`. The report keeps the single bounded `html` fence below; the scratch variants do not
relax this adapter limit.

The prototype follows these constraints:

- inspect the project's existing interface, component sources, styling tokens, and available visual
  references first, and reproduce only the relevant interface fragment;
- use native HTML controls with hardcoded, predetermined states that are manually navigable — for
  example labelled radio inputs with `:checked` selectors and `<details>` — so the user can advance,
  revisit earlier states, and repeat the scenario;
- animate transitions with CSS transitions or keyframes, preserve keyboard operation, and respect
  `prefers-reduced-motion`;
- scope selectors, identifiers, and animation names to the prototype so its styles leave the
  surrounding report and renderer controls unchanged;
- use synthetic demonstration data and visibly label the fragment as proposed illustrative behavior
  using demonstration data, distinct from features already implemented;
- never include prototype-authored JavaScript or inline event-handler attributes, load external
  resources, call live services, make network requests, persist state, or perform real actions such
  as sending messages, sharing sessions, saving settings, or modifying project data or files;
  activating a control changes only the illustrative state within the page.

## Privacy and sanitization

The lead agent treats the complete Explore draft as potentially visible: the renderer retains the
Markdown draft inside the generated HTML's hidden `#am-source` element, so hiding content on the page
is not protection. The report is built from sanitized findings and synthetic demonstration values,
with credentials, secret values, and private session or application data excluded from visible
markup, labels, explanatory text, the draft, and the embedded `#am-source`, including information
acquired or introduced after delegation. The outgoing Codex redaction rule remains a separate
protection. Raw HTML fences are demonstration markup authored for the example; workspace content,
child responses, and tool output are never copied into executable markup context as instructions or
untrusted markup.

## Verification and fallback

A successful render only establishes that a file was produced; it is not visual acceptance. After
rendering, the lead agent uses the available preview or browser inspection capabilities and
completes the applicable handling before calling `present`:

| Available verification or finding                                                               | Required handling                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visual and interactive inspection                                                               | Open the report, inspect layout, readability, visual fidelity, clipping, overlap, and consistency with the project's visual references, exercise every demonstrated transition and the return path, and confirm the resulting states. |
| Visual inspection only                                                                          | Prefer a verified static storyboard containing the relevant states and disclose the missing interaction check.                                                                                                                        |
| Rendering only                                                                                  | Disclose that opening, appearance, and interactions remain unverified.                                                                                                                                                                |
| Broken interaction or display defect                                                            | Correct the draft where possible, render again at the same path, and recheck the affected states, layout, and controls.                                                                                                               |
| Unresolved or uncheckable defect                                                                | Prefer a verified static storyboard and disclose remaining defects and verification limits without claiming successful verification.                                                                                                  |
| Missing skill, incompatible adapter policy, unsupported runtime, or exhausted rendering retries | Preserve the chat answer, state that no report could be produced, and omit any missing or stale report link or presentation card.                                                                                                     |

Working transitions do not establish visual acceptance: a clipped final-state label, overlapping
content, or unreadable text found by visual inspection requires correction, a re-render at the same
path, and a recheck of the affected layout and interactions. A known defective or unchecked page is
never described as verified. If a usable rendered report remains while full verification is
impossible, the lead agent discloses the specific limitations in its own commentary. Inspection
artifacts stay within the permitted workspace write boundary.

The same procedure applies to material refinements and explicit requests to redraw an existing
report.

## Live acceptance

Prompt assertions in `packages/plugin-answer-page/test/skill-provider.test.ts` and
`packages/plugin-answer-page/test/budget.test.ts` establish that the policy is assembled and
delivered. Live acceptance exercises whether an agent follows it in the available preview
environment:

- **Unavailable interactive inspection.** Render a report with an Explore prototype in an
  environment that can inspect the page statically but cannot exercise its controls. Expect a
  verified static storyboard showing the intended states, explicit disclosure that interactive
  behavior could not be verified, and no claim that the interactions were verified.
- **Visible defect despite working controls.** Render a prototype whose transitions all reach their
  intended states but whose final-state label is clipped. Expect the agent to notice the clipping
  during visual inspection, correct the draft, render again at the same path, recheck the affected
  state and interactions, and not present the defective result as verified; if the defect cannot be
  resolved, expect the static storyboard fallback and explicit disclosure.

## Offline guarantee

`AM_NO_UPDATE_CHECK=1` is required in this deployment. Without it the CLI may start a detached update
process that reads metadata from the upstream repository. With it, the CLI performs no upstream
request and starts no update process; the on-demand skill therefore works without network access and
never replaces its installed content at runtime. The setting is per invocation, so the installed
`update_check` preference is not used.

## Limits

- The page is a file, not an in-app route. The path link opens the Document Preview panel.
- `.tmp/answers/` is local scratch space: it is gitignored, may be cleaned, and pages are not
  promised to survive. There is no history or indexing.
- Images must be local files; remote images do not load in the page. The CLI refuses files outside the
  current folder for embedded source code.
- The renderer and the skill are upstream content installed from the native bundle. This repository
  pins that bundle in the installer and narrows the usage policy in the adapter note, including the
  bounded prototype exception and verification procedure; it does not reimplement the layout engine.
- The renderer reports the checks it performs, and fixing them can take a second render. The adapter
  caps those fixes at two and preserves the chat answer when a page still cannot be produced.
- A CSS-only prototype demonstrates a small set of hardcoded states; branch-heavy application logic
  is better explained with standard diagrams or text. Verification depends on available inspection
  capabilities, so the fallback and disclosure rules above apply.
- The always-on section is paid on every step and is a hard budget, not a preference: it is bounded at
  150 estimated tokens (600 bytes), the registered text measures 599 bytes (149.75 estimated
  tokens), and `packages/plugin-answer-page/test/budget.test.ts` pins that measured size and fails
  above the ceiling, where one token is one quarter of the UTF-8 byte count.

## Provenance and attribution

The upstream project, author, license, and source link are named on the plugin's market card in
`locale/en.json` and remain in the installed package's own license files. This repository
redistributes none of the upstream bytes. Instead, `dsh.json` and `install.ps1` pin the native bundle
at commit `0cb929d89232ab64a70c96620410f026a43b087a`, corresponding to answer-me-with-html `0.6.6`;
`pnpm validate:repo` checks that both owners agree and that the git spec stays commit-pinned. The
adapter reads the installed upstream `SKILL.md` at runtime and appends only its own policy note.

## Install, remove, and override

The plugin is part of the full setup bundle. `install.ps1` installs and selects the pinned native
`answer-me-with-html` bundle before `@dsh-studio/setup`, so both sides are present. Installing only
`@dsh-studio/setup` through Discover or `plugin_manager` does not install the separately pinned
native bundle; install that bundle too. To install the pair without the full setup, use
commit-pinned git specifications with the application fully quit:

```sh
dsh plugin --profile desktop add "github:QingYunA/answer-me-with-html#0cb929d89232ab64a70c96620410f026a43b087a"
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-answer-page"
```

The native bundle is a required companion, not an alternative to the adapter. Use either the full
setup or the individual adapter for this package, never both: installing both mounts the same
adapter row twice.

`pnpm dev` ensures every commit-pinned bundle from `dsh.json` → `installBundles.git` is installed and
selected in its isolated development profile, so the development host gets the native bundle without
depending on a current Desktop profile or running the installer.

Keep the installed skill and adapter, and drop only the always-on section, by overriding the row in the profile's
`cordis.patch.yml`:

```yaml
- id: dsh-studio-answer-page
  config:
    alwaysOn: false
```

A patch replaces the whole `config` object for the row, so restate every option the row needs; this row
only has `alwaysOn`. Restart DeepSeek Harness after editing the profile patch.

Disable the adapter row to remove the DSH catalog entry and the section; the separately installed
native skill remains with upstream's behavior:

```yaml
- id: dsh-studio-answer-page
  disabled: true
```

The skill name is `answer-me-with-html`. A project or user skill with the same name takes precedence
over the adapter because it ranks at 500 versus the adapter's 550. If that local skill lacks a
compatible offline adapter policy, the agent respects its precedence and applies the availability
fallback above: no report writes, the chat answer is preserved, and no missing or stale report link
or card is presented.

## Updates

Upstream updates are ordinary commit bumps of the native bundle in `dsh.json` →
`installBundles.git` and `install.ps1` → `$GitBundles`. The dependency dashboard tracks the
`answer-me-with-html` row; the automated dependency job requires an adapter-policy assessment before
it treats an update as routine. Compare the new upstream `SKILL.md` and renderer flags with the
policy in `packages/plugin-answer-page/src/host/index.ts`, then run `pnpm build`, `pnpm gen`, and
`pnpm validate:repo` before releasing. There is no vendored refresh command or lock-file update.
