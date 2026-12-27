## 1. OneDev forge provider

- [x] 1.1 Register an optional OneDev provider from the existing plugin when `forge` is mounted and the saved server URL is present, replacing or disposing it with settings and plugin lifetimes.
- [x] 1.2 Implement remote and pull-request URL mapping, canonical URLs, head-branch lookup with default-branch and fork filtering, and authenticated readiness.
- [x] 1.3 Implement status snapshots and briefs with review, conflict, build, merge, merge-strategy, and changed-line mapping; support both newer diff and older patch-info/download endpoints and cache statistics per head.
- [x] 1.4 Implement head-checked diffs, file text and file URLs, merge with stale/unknown outcomes, and draft-ready marking; leave unavailable optional forge capabilities absent.

## 2. Session binding

- [x] 2.1 Bind successful `tod_run` pull-request outputs to the Session through `forgeSession.track` without changing tool results.
- [x] 2.2 Register the `tod` forge-session command rule with URL/qualified-reference selection and own-link output parsing.

## 3. Tests and documentation

- [x] 3.1 Add focused tests for URL mapping, status/brief mapping, patch fallback, head lookup, merge/ready actions, readiness, command selection, tool-result binding, and HTTP classification.
- [x] 3.2 Document the panel and Session-list behavior, limits, and native-settings requirement; update plugin metadata and OpenSpec artifacts.

## 4. Verification

- [x] 4.1 Verify the provider against the configured OneDev server through the dev host: readiness, status, head lookup, diff fallback, and file text.
- [x] 4.2 Run affected package tests, type checks, lint, build, generation check, and repository validation; archive the change when green.
