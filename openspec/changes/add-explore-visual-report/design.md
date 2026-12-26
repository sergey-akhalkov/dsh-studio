# Design

## Context

The Explore handoff and Answer Page policies are independent prompt contributions. The Explore addendum controls delegation and attribution, while the Answer Page plugin supplies an always-on trigger and an on-demand rendering skill. Neither currently owns the transition from delegated research to a user-facing visual report.

The existing renderer already supports self-contained pages and embedded HTML. Its Content Security Policy (CSP) permits inline styles and restricts scripts to renderer-provided hashes. The separately installed native answer-me-with-html bundle owns the renderer and skill, while the DSH adapter supplies the deployment policy.

Three constraints shape the design.

- The Explore addendum currently occupies 2,628 bytes and must remain below 4,096 bytes.
- The Answer Page trigger currently occupies 592 of its permitted 600 UTF-8 bytes.
- The Answer Page adapter note loads only when the skill is requested and has no separate fixed byte budget.

See [proposal.md](proposal.md) for motivation and the [Explore](specs/openspec-skills/spec.md) and [Answer Page](specs/answer-pages/spec.md) deltas for the behavioral contracts.

## Goals / Non-Goals

**Goals**

- Assign each instruction to the prompt contribution that has the necessary context to enforce it.
- Reuse the installed native offline renderer and existing workspace delivery mechanism.
- Preserve the read-only research boundary while allowing narrowly scoped visual deliverables.
- Keep the implementation portable across projects and independent of a particular browser automation tool.

**Non-Goals**

- Implementing proposed features during Explore or generating production-ready interface code.
- Adding a renderer, plugin, dependency, persistent report registry, or configuration option.
- Changing upstream assets, renderer CSP, delegation transport, or prompt budgets.
- Introducing a mandatory design workflow or modifying `huashu-design`.

## Decisions

### 1. Divide responsibility between the existing prompt contributions

Keep the policy in three existing locations.

| Location | Responsibility |
| --- | --- |
| `packages/plugin-openspec/assets/guidance/explore-handoff.md` | Decide when Explore needs a report, assign ownership to the lead, preserve attribution, authorize temporary report writes, require appropriate prototypes and verification, and handle an unavailable or incompatible answer-page skill. |
| `SECTION_TEXT` in `packages/plugin-answer-page/src/host/index.ts` | Distinguish explicit page requests from automatic triggers, defer automatic rendering to Explore's text-only rules, clarify the recipient of an excluded delegated report, and limit the brevity instruction to the agent's own accompanying text. |
| `skillAdapterNote()` in the same file | Respect Explore eligibility and define the detailed rendering exception, prototype constraints, privacy rules, verification procedure, presentation, and rendering failure handling. |

Apply the following decision order to user-facing Explore replies.

1. Honor an explicit request for a page or visual explanation through the existing requested-page policy. A plain-text-only request stays in chat.
2. Without an explicit page request, apply Explore's automatic exclusions before the ordinary complexity heuristic. Fact lookups, minor clarifications that leave the proposal unchanged, and suspended pages stay in text.
3. For other substantive investigations, load `answer-me-with-html` regardless of the ordinary complexity threshold.

The general trigger and loaded adapter follow the same distinction. Asking to repeat an existing sequence of state transitions leaves the report untouched. Explicitly asking for that sequence on an HTML page renders it at the existing report path. An explicit request applies to that reply and does not resume automatic pages for the session.

Preserve the existing precedence of project and user skills over the DSH adapter. Before writing any requested or automatic report, the lead checks that the resolved skill supplies a compatible adapter policy covering offline rendering, workspace-confined writes, and the bounded prototype exception. A same-name local upstream skill can lack these instructions even when the Answer Page plugin is enabled. The lead respects the resolved skill and does not bypass it by invoking the installed renderer directly.

The Explore addendum owns the fallback when the skill or compatible adapter policy is unavailable because the DSH adapter may never load. The lead preserves the chat answer, states that no report was produced, and omits any missing or stale report link and presentation card, including a previous report from the same investigation.

Keep the general trigger at order 140. Preserve its ordinary complexity conditions, suspension command, and registration behavior. The following candidate for `SECTION_TEXT` measures 599 UTF-8 bytes with LF separators and no trailing newline.

```text
Honor explicit page requests. Explore's text-only rules override automatic triggers.
Check before composing the reply. For a flow, architecture, request path, comparison of three or more options,
hierarchy, ranked findings, or state machine, load the answer-me-with-html skill and render one page even when the user did not ask.
After checks, `present` with a brief note and page link. Skip automatic pages for small talk,
a one-line fact, a code-change reply that is only a diff, a delegated report to a parent, or a request for plain text.
"stop answer pages" pauses this trigger for this session.
```

Measure the final registered text during apply and update the phrase assertions alongside any wording changes. Preserve the 600-byte limit.

Placing all instructions in the always-on section would exceed its budget and charge unrelated sessions for Explore behavior. Placing everything in the Explore addendum would duplicate the rendering policy and consume most of its remaining space.

### 2. Separate research ownership from presentation ownership

The existing evidence pack, secret redaction, read-only Codex invocation, and same-child follow-up mechanism remain intact. The child receives an explicit text-only assignment.

Determine whether the delegated-report exclusion applies by the recipient. A child returning research to its parent produces text. A lead answering the user evaluates the visual report policy, including when its answer contains delegated research.

The lead prepares the report after receiving the research and completes the applicable verification or fallback procedure before delivering it. The chat preserves the following order when a report is produced.

1. One line identifying Codex.
2. The complete, unchanged Codex answer.
3. The lead's separately identified commentary and final report link.

The 2–3 line limit applies to the third part. The report synthesizes the research and distinguishes observations, proposed behavior, and unresolved questions without reproducing the entire quotation.

An unavailable Codex child activates the existing attribution fallback. Delegation suspension and answer-page suspension remain independent. A disabled always-on section leaves the corresponding on-demand guidance available.

Moving the quotation into the HTML would weaken the existing chat attribution contract. Asking Codex to produce the report would expand the child's permissions and split responsibility for verification.

### 3. Reuse one workspace-local report per investigation

Replace the unconditional workspace-write prohibition in the Explore addendum with an explicit, lead-only exception for temporary answer artifacts. The exception also addresses the upstream confirmation requirement for these specific writes. Capturing an OpenSpec change or modifying project files retains its existing authorization requirements.

Use the current rendering contract.

| Artifact or setting | Value |
| --- | --- |
| Draft | `<workspace>/.tmp/answers/<slug>.md` |
| Rendered report | `<workspace>/.tmp/answers/<slug>.html` |
| Renderer state | `AM_HOME=<workspace>/.tmp/answers/.am` |
| Offline execution | `AM_NO_UPDATE_CHECK=1` and `--no-open` |

Pass the draft by file path and use the explicit `-o` destination. This avoids renderer-managed copies of stdin drafts and default home-directory state.

The lead retains the report path in the investigation's conversation context. An eligible material refinement or explicit page request for the same investigation reuses the draft and output paths, updates the relevant content, and repeats verification. A separate investigation receives a distinct available slug. Minor clarifications and suspended automatic pages leave existing artifacts untouched unless the user explicitly requests a page.

A persistent index would introduce lifecycle and concurrency concerns for disposable files. Conversation context and the existing explicit output path are sufficient.

### 4. Embed a bounded CSS-only prototype

Use the renderer's standard panels, diagrams, tables, and text for the report. When a proposed user-visible interaction requires project-specific controls or states, permit a single bounded `html` fence containing the illustrative markup and CSS.

The adapter explicitly narrows its existing prohibition on hand-written HTML and CSS for this case. The prohibition continues to apply to the surrounding page layout and manually authored SVG coordinates.

The prototype follows these conventions.

- Inspect the project's existing interface, component sources, styling tokens, and available visual references before choosing the layout.
- Reproduce only the relevant interface fragment and identify it visibly as proposed behavior using demonstration data.
- Represent states with native HTML controls such as labelled radio inputs, `:checked` selectors, and `<details>`. Use scoped CSS transitions or keyframes for movement.
- Allow users to advance, revisit earlier states, and repeat the scenario. Preserve keyboard operation and respect reduced-motion preferences.
- Scope selectors, identifiers, and animation names to the prototype so its styles cannot unintentionally reshape the surrounding report.
- Use synthetic content and predetermined outcomes. Exclude external resources, event-handler attributes, prototype-authored scripts, live requests, persistence, and application operations.

The renderer passes raw HTML fences through and permits inline styling. CSS-driven states therefore fit the existing CSP without modifying the renderer or authorizing arbitrary scripts.

A separate HTML application would create another deliverable and bypass the established rendering flow. A mandatory `huashu-design` invocation would introduce an additional design process for a small, predetermined demonstration. Neither is necessary for the approved interaction model.

### 5. Treat the complete draft as potentially visible

The renderer retains the Markdown draft inside the generated HTML's hidden `#am-source` element. Filtering only the visible page would leave sensitive source material recoverable.

The lead constructs the report from sanitized findings and synthetic demonstration values before writing the draft. It excludes credentials, private session content, and sensitive application data from markup, labels, embedded source, and explanatory text.

Raw HTML fences receive content authored for the demonstration. Workspace content, child responses, and tool output must never be copied into an executable markup context as instructions or untrusted markup.

The existing outgoing Codex redaction rule remains a separate protection. Report sanitization covers information acquired or introduced after delegation.

### 6. Separate rendering success from visual acceptance

Keep the existing renderer diagnostics and two-fix retry limit. A successful render establishes that a file was produced. The lead then uses available preview or browser inspection capabilities to evaluate the resulting artifact.

| Available verification or finding | Required handling |
| --- | --- |
| Visual and interactive inspection | Open the report, inspect its layout, compare it with project references, exercise every demonstrated transition, and confirm the resulting states and return path. |
| Visual inspection only | Prefer a verified static storyboard containing the relevant states and disclose the missing interaction check. |
| Rendering only | Disclose that opening, appearance, and interactions remain unverified. |
| Broken interaction or display defect | Correct the draft where possible, render again at the same path, and recheck the affected states, layout, and controls. |
| Unresolved or uncheckable defect | Prefer a verified static storyboard. Disclose remaining defects and verification limits without claiming successful verification. |
| Missing skill, incompatible adapter policy, unsupported runtime, or exhausted rendering retries | Preserve the chat answer, explain that the report could not be produced, and omit any missing or stale report link or card. |

Inspect the intended preview environment when available, including readability, clipping, overlap, and consistency with the project's visual conventions. Check every demonstrated state. A clipped final-state label requires correction and renewed inspection even when all transitions work. Keep verification artifacts within the permitted write boundary by using available inspection tools without saving additional project files.

Complete the applicable checks and defect handling before calling `present` with the final absolute report path and finishing the reply with the matching Markdown link. If a usable rendered report remains but full verification is impossible, disclose the specific limitations in the accompanying commentary. Never describe a known defective or unchecked result as verified. Apply the same procedure to material refinements and explicit requests to redraw an existing report.

A mandatory browser automation dependency would narrow portability across installations. Capability-based verification preserves the existing deployment model while making verification claims explicit.

### 7. Test the assembled guidance and document live acceptance

Update the existing skill-provider and budget tests alongside the prompt text. Preserve existing assertions for delegation, attribution, redaction, suspension, pinned provenance, and offline rendering.

Extend coverage for the lead-only write exception, report eligibility, recipient distinction, quotation length exception, prototype boundaries, refinement behavior, and verification fallback. Load the Explore skill without registering Answer Page and assert that its own addendum covers both a missing skill and a same-name local override without compatible adapter instructions.

Verify that the registered trigger and loaded policies distinguish automatic exclusions from explicit page requests. Exercise the same state-sequence clarification with and without an explicit HTML request. Assert that the verification guidance requires correction and rechecking for both interaction failures and observed display defects.

Keep the Explore guidance below 4,096 UTF-8 bytes with LF endings and the Answer Page trigger within 600 bytes. Record the final measured trigger size in `docs/answer-pages.md`.

Document the combined workflow in `docs/openspec.md` and the rendering contract in `docs/answer-pages.md`. Include live acceptance cases for a user-facing interaction, an internal architecture investigation, a material refinement, both clarification formats, suspended pages, a disabled Answer Page plugin, an incompatible local override, unavailable interactive verification, and a visible defect despite working controls.

Prompt assertions establish that the instructions are delivered. Live acceptance checks establish whether an agent follows them and whether a representative prototype works in the available preview environment.

## Risks / Trade-offs

- **[Prompt-only enforcement]** Agents can overlook instructions or resolve competing guidance inconsistently. → Keep ownership explicit, remove contradictory wording, test assembled prompts, and exercise representative Explore sessions.
- **[Prompt budget pressure]** Additional wording can exceed either existing limit. → Keep detailed prototype guidance in the on-demand adapter, measure both contributions, and preserve the existing budget tests.
- **[Local skill overrides]** A same-name skill can omit the adapter offline rendering policy. → Preserve local precedence, check the resolved instructions before writing, and use the Explore text fallback when compatibility is absent.
- **[Visual drift]** A schematic demonstration can imply greater fidelity than the available evidence supports. → Ground the design in current project references, label proposed behavior, and disclose unverified visual assumptions.
- **[Privacy exposure]** Raw markup and retained draft content can expose sensitive information. → Sanitize before writing, use synthetic data, and inspect both visible content and embedded source.
- **[Preview compatibility]** A preview environment can restrict controls or CSS behavior. → Inspect every state, correct detected display and interaction defects, and prefer a checked static storyboard when verification cannot succeed.
- **[Limited interaction complexity]** CSS-only scenarios cannot reproduce arbitrary application logic. → Demonstrate a small set of meaningful states and explain complex branches with standard diagrams.
- **[Stale or overlapping reports]** A failed refinement or reused slug can misrepresent an investigation. → Reuse paths only within the same investigation, choose distinct paths for unrelated work, and present only the current successfully rendered result.

## Migration Plan

1. During apply, update the plugin-owned guidance, trigger, adapter note, corresponding tests, and documentation together. Leave the native bundle pin and upstream content untouched.
2. Outside any live review, run `pnpm build` followed by `pnpm gen` to regenerate the committed build and setup outputs. Then run the focused provider and budget tests against the freshly built `lib/index.js` files. Never edit generated files manually.
3. Verify generated-file consistency, run the integration gate, and perform representative live acceptance against the assembled guidance. Complete the normal OpenSpec review, synchronization, and archive workflow.
4. Distribute the change through the existing plugin and setup/release process. Existing profiles require no configuration changes or data migration.

Rollback consists of reverting the plugin-owned changes, regenerating the corresponding build and setup outputs, and distributing the restored version through the normal release process. Existing temporary reports require no conversion or cleanup.
