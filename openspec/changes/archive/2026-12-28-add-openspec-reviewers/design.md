# Design

## Context

See `proposal.md` for the motivation. The current plugin appends static
`assets/guidance/delivery-guidance.md` text to the loaded `openspec-propose`,
`openspec-update-change` and `openspec-apply-change` bodies through `OpenSpecSkills` in
`src/host/skills.ts`. The reviewer instructions say only "fresh read-only reviewer" and
"independent reviewer"; no tool is named. The `plugins.row.config` page in
`src/client/index.tsx` renders only the read-only rulebook and runtime summary, while
`src/host/index.ts` accepts a small config without exposing a DSH config schema.

DSH exposes reviewer tools as ordinary tools registered in the Host: optional
`@deepseek-ai/dsh-subagent-codex` registers `subagent_codex`, optional
`@deepseek-ai/dsh-subagent-claude-code` registers `subagent_claude_code`, and the in-process
spawn tool is `subagent`. Their model and authentication settings stay with those providers.
A tool can be registered while a particular Agent preset hides it from the model, so the
settings page can report only Host registration, not per-session callability.

## Goals / Non-Goals

**Goals:**

- Give each review kind one explicit preferred reviewer tool with a deterministic fallback order.
- Make the delivered guidance name concrete tools and preserve author/reviewer independence.
- Make the preference editable in the existing OpenSpec plugin settings page with Host-backed
  availability, without changing the read-only rulebook or runtime behavior.
- Keep existing configs valid with Codex defaults, and generate setup defaults and vendored output
  through the repository's normal generators.

**Non-Goals:**

- No new review engine, scheduler, approval service, or persistent fallback state.
- No hard read-only enforcement or permission-mode change for Codex or Claude providers.
- No pinning of the `subagent` backend to a specific LLM model or provider route.
- No dynamic rewrite of a skill already loaded in a conversation and no always-on prompt section.
- No automatic installation of the Codex or Claude provider bundles.

## Decisions

### D1. Reviewer configuration is three IDs under `reviewers`

Add `reviewers?: { spec?: ReviewerId; lane?: ReviewerId; integration?: ReviewerId }` to
`BundleConfig`, where `ReviewerId` is `codex | claude | subagent`. Resolve missing fields,
including a missing `reviewers` object, to `codex` for every kind. Reject an unknown ID at config
validation instead of substituting a reviewer silently. Add a DSH config schema in a new
`src/host/config.ts` using `@deepseek-ai/schemastery`, following the existing
`plugin-onedev-cli` pattern, and export `Config` from the Host entry. Keep the existing runtime
options in the schema so saving reviewer fields never discards them.

The IDs select execution tools, not model IDs. The host owns one mapping used everywhere:

| Reviewer | Tool | Provider settings own |
| --- | --- | --- |
| `codex` | `subagent_codex` | Codex model, login, approval mode |
| `claude` | `subagent_claude_code` | Claude model, login, permission mode |
| `subagent` | `subagent` | Subagent model route and reasoning effort |

Alternative rejected: selecting LLM provider/model IDs directly. The reviewer choices cross three
different tool contracts, and Codex/Claude do not accept the generic subagent model fields.

### D2. Availability is Host tool registration; resolution is preferred-first with a fixed tail

A pure Host resolver takes the reviewer preferences and a predicate for registered tool names. For
each kind it returns the ordered candidates without duplicates: the preferred reviewer first, then
`codex`, `claude`, `subagent`. It reports the preferred reviewer, the Host-effective reviewer (the
first registered candidate) when any, and whether that reviewer differs from the preferred one. If
no candidate is registered it reports no Host-effective reviewer. The resolver never mutates
preferences.

The settings page obtains this view from the Host with no live session. Availability means the
reviewer backend is registered in the Host at read time: a reviewer tool is registered directly, or
for the native `subagent` backend its `spawn` provider is registered. The native `subagent` tool is
normally registered inside Agent presets, so the root tool registry cannot see it until a preset is
mounted; its Host-registered `spawn` provider is the stable registration signal. The check does not
probe login, quota or an Agent preset's tool allowlist. If the optional tools service is unavailable
or throws, the view reports an unavailable status; it must not present an empty list as proof that
no reviewer exists. Host-effective is observational only: the agent still checks which tools it can
call in its own session when following the delivered guidance. A registered backend hidden by the
current preset does not change the Host view, but can make the actual review incomplete when no
callable fallback exists.

Alternative rejected: inspecting provider packages or running availability probes. Package
presence is not registration, and a probe would add startup/login side effects and still not prove
the current Agent can call the tool.

### D3. Fallback is a guidance contract, not a scheduler

For each kind the guidance order is the same as D2. On a missing tool or a technical failure before
a verdict, the agent moves to the next available tool and records the fallback. Before every
reviewer call, including Claude and Subagent, a fallback and repeated rounds, the agent replaces
credentials, tokens, keys and secret values with synthetic markers and names the redacted
categories without exposing values. A valid review verdict, including FINDINGS, keeps the same
reviewer for the repair round; the reviewer is not switched to seek PASS. If no reviewer tool is
callable or a review cannot be completed, the review stays incomplete and no PASS is written; the
lead never reviews its own work.

A fallback is reported with the preferred reviewer, the actual reviewer and the reason when they
differ. The saved preference is never overwritten by a fallback. A hard enforcement service was
considered and rejected for this change: it would duplicate the native subagent lifecycle and is not
needed to fix the missing executor instruction. The limitation stays explicit in the settings copy
and generated guidance.

### D4. Generated routing block is added when a skill body is loaded

Keep `delivery-guidance.md` as the generic policy and change its review steps to require the
concrete reviewer named by the generated block instead of a generic "fresh reviewer". In
`OpenSpecSkills.get`, for `openspec-propose`, `openspec-update-change` and
`openspec-apply-change`, append a generated block after the static guidance and before the adapter
note. The block is built from the current reviewer preferences at each load, names all three review
kinds with their tool names, and states the fallback, secret-redaction, no-self-review and findings
rules. The generated block MUST be at most 2,048 UTF-8 bytes measured on the block alone, excluding
the static guidance, adapter note and concatenation separators, for every one of the 27 preference
combinations. The static asset keeps its existing 10,240-byte cap. The block contains no
availability-dependent tool omission, so a session that can call a fallback still receives the
full order.

Explore guidance and the skill catalog descriptions remain unchanged. Material changes to the
reviewer config take effect on the next skill load or new session; an already loaded skill body is
not rewritten. Alternative rejected: adding an always-on prompt section. That would pay prompt cost
outside OpenSpec work and would overlap the existing Explore and change-delegation sections.

### D5. Existing settings page gains an editable reviewer section; the rulebook stays read-only

Keep the `plugins.row.config` registration for both plugin installation forms. Mark the reviewer
config fields `.volatile()` so DSH's settings form projection exposes them; read their live values
through the volatile getter and write dirty reviewer keys through the Host-provided configuration
form (`form.state`, `form.mutate`) so revision conflicts and profile write rules stay owned by DSH.
Add three labeled controls (`Spec review`, `Lane review`, `Integration review`) above the existing
read-only rulebook, with an explicit note that routing is prompt-level guidance and does not
technically enforce reviewer choice or a read-only reviewer boundary.
Offer only currently registered tools as selectable options. If the saved preference is not
available, show it as saved but unavailable together with the effective fallback; do not silently
replace it. Show save, saved, read-only and error states with the existing DSH primitives. When the
form is absent, the section is read-only with a reason; the rulebook still loads.

Extend the existing `/api/plugins/dsh-studio-openspec/rules` response additively with an optional
reviewer view (available IDs, ordered candidate IDs, preferred and effective IDs). Keep its
existing workflow and runtime fields and its no-session, no-side-effect behavior. Build the
reviewer view in the Host from the config resolver and tool registry; when the tools service is
unavailable return an explicit unavailable status. The UI fetches reviewer data with the rulebook
request and offers Retry on failure. Alternative rejected: a new write route from the client to the
profile patch; the config form already owns safe config persistence and conflict handling.

### D6. Defaults and generated surfaces

The plugin's own defaults and `packages/setup/defaults.yml` both select `codex` for all three
kinds. Add the setup row config with only the reviewer preferences; the plugin's schema keeps the
existing runtime defaults. The plugin manifest lists publishable files explicitly, so add the new
emitted `lib/config.*` and `lib/reviewers.*` modules to `package.json` `files` before generation.
Regenerate the setup patch and vendored package after the source changes, and never hand-edit
generated output. Verify both the built plugin and the vendored setup copy contain every emitted
Host module and that no package import points at a missing file. Per the repository's code-first
docs convention, expose preferences, tool mapping, fallback, availability limits and the fact that
`subagent` is not a guaranteed DeepSeek model through the schema, settings copy, rulebook, generated
guidance and tests rather than standalone prose docs.

## Risks / Trade-offs

- **Prompt-level review routing can be ignored.** The guidance names tools and fallback rules, but
  the Host does not intercept a wrong tool call. Mitigation: explicit generated names, review-record
  disclosure, tests over the delivered text, and a documented limitation; a future enforcement
  runner can replace the instruction without changing the config schema.
- **Host registration differs from the current session's tool list.** A preset can hide a
  registered tool. Mitigation: settings copy says "available in this profile", and the guidance
  tells the agent to use the next tool actually available in its session; the resolver never claims
  per-session availability.
- **`subagent` does not mean a fixed DeepSeek model.** In this profile its current route is
  DeepSeek, but route settings can change. Mitigation: the UI labels it the native Subagent tool
  route, not a model promise; pinning a DeepSeek route stays a separate decision.
- **Old loaded skills keep old routing.** A config edit cannot rewrite a skill body already in a
  conversation. Mitigation: state next-load/new-session application in the settings copy and show
  current effective routing on the settings page.
- **Config schema additions can affect the existing runtime page.** Mitigation: keep all existing
  config fields optional with their current defaults, use the Host form only for reviewer keys, and
  test the old rulebook route response both with and without reviewer data.
- **A newly missing tool could look like a lost preference.** Mitigation: keep the saved ID visible,
  display the effective fallback separately, and never write a fallback back to config.

## Migration Plan

Existing profiles have no `reviewers` object and receive Codex defaults without a config rewrite.
Fresh setup installs receive explicit Codex defaults from `packages/setup/defaults.yml`. Rolling
back to an older plugin version leaves the additive `reviewers` object unused; no workspace files
or review records are migrated. The setup patch and vendored copy are regenerated in the final
serial tail after both implementation lanes merge.

## Open Questions

None that change the requirements or task breakdown. Hard read-only enforcement and pinning the
fallback to a specific DeepSeek route remain explicitly deferred follow-ups.
