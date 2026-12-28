# GIF Evidence

- **Artifact**: `openspec/changes/add-openspec-reviewers/reviews/reviewer-settings.gif`
- **Environment**: isolated throwaway `DSH_HOME` under `.tmp/gif-home`, profile created from the web
  template, local setup bundle linked from this worktree, Codex subagent bundle installed; the
  profile patch seeded `reviewers.integration: claude` so the saved-unavailable fallback state is
  visible while Claude is not installed.
- **Capture**: three actual browser frames (no synthetic or edited UI): initial settings page,
  changed Lane reviewer, and saved result. The GIF was assembled from those frames and inspected.

## Steps exercised

1. Opened Plugins → dsh-studio → filtered components to OpenSpec → Configure OpenSpec.
2. The OpenSpec row page showed Reviewer preferences with editable Spec, Lane and Integration
   selects. Spec and Lane selectable options were Codex and Subagent only; Claude was absent.
   Integration showed its saved `claude` preference as disabled `Claude (saved, unavailable)` and
   displayed Host-effective Codex with `fallback from Claude`.
3. Selected Subagent for Lane review. Save became enabled.
4. Clicked Save. The page reported `Reviewer preferences saved.`, retained the saved Integration
   Claude preference, and refreshed Lane's Host-effective line to `Subagent (subagent)`.
5. Verified the reviewer limits note states that routing is guidance, not technical enforcement,
   and that the Host does not intercept a wrong reviewer call or enforce a read-only boundary.

No credentials, tokens, session content or unrelated application data are included in the frames.
The temporary host was stopped after capture. The GIF is committed under the change reviews
directory for PR attachment; the PR body should link it when the PR is opened.
