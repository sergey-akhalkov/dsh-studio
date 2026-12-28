# GIF Evidence

- **Artifact**: `openspec/changes/add-openspec-reviewers/reviews/reviewer-settings.gif`
- **Environment**: isolated throwaway `DSH_HOME` under `.tmp/gif-home`, profile created from the web
  template, local setup bundle linked from this worktree, Codex subagent bundle installed; the
  profile patch seeded `reviewers` `spec: codex`, `lane: codex`, `integration: claude` so both the
  initial editable choice and the saved-unavailable fallback state are visible while Claude is not
  installed.
- **Final tree**: captured on commit `c39f66921` (upstream merge `7ddbc1e4e`, including the
  code-first docs change, rc67 guidance and the updated Subagent tool-route settings copy). The
  final commit `197bdb397` only adds the upstream observability test fix outside the visible
  behavior.
- **Capture**: four actual browser frames (no synthetic or edited UI): initial settings page, the
  Lane review dropdown opened to show its options, changed Lane reviewer, and saved result. The GIF
  was assembled from those frames and inspected.

## Steps exercised

1. Opened Plugins → dsh-studio → filtered components to OpenSpec → Configure OpenSpec.
2. The OpenSpec row page showed Reviewer preferences with editable Spec, Lane and Integration
   selects. Opening the Lane review dropdown showed only Codex and Subagent; Claude was absent.
   The Spec and Integration option lists were also verified programmatically as Codex and Subagent
   selectable only.
   Lane started as saved `codex`; Integration showed its saved `claude` preference as disabled
   `Claude (saved, unavailable)` and displayed Host-effective Codex with `fallback from Claude`.
3. Selected Subagent for Lane review. Save became enabled.
4. Clicked Save. The page reported `Reviewer preferences saved.`, disabled Save and Discard, saved
   Lane as `subagent`, retained the saved Integration Claude preference, and refreshed Lane's
   Host-effective line to `Subagent (subagent)`.
5. Verified the reviewer limits note states that routing is guidance, not technical enforcement,
   that the Host does not intercept a wrong reviewer call or enforce a read-only boundary, and
   that Subagent selects the native Subagent tool route, not a fixed model.

No credentials, tokens, session content or unrelated application data are included in the frames.
The temporary host was stopped after capture. The GIF is committed under the change reviews
directory for PR attachment; the PR body should link it when the PR is opened.
