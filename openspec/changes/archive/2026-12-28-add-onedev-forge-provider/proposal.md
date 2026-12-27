# Proposal

## Why

The native DSH Change requests panel and Session-list indicator only understand the GitHub and
GitLab forge providers shipped with the forge bundle. Sessions that create or work on OneDev pull
requests therefore receive no visual status, while GitHub sessions show review, checks, conflicts,
diff size, and merge readiness. OneDev is already a first-class workflow in this setup, so its pull
requests should use the same provider-neutral panel and discovery path.

## What Changes

- Register a OneDev provider with `ctx.forge` from the existing OneDev CLI plugin when the profile
  enables the forge bundle and the plugin's native settings contain a server URL.
- Map OneDev pull-request status into the DSH snapshot and brief contracts: state, draft flag,
  branches, reviewers, merge conflicts, current builds, changed-line counts, merge methods, and
  readiness. Support OneDev's newer diff endpoint and the older patch-info/download endpoint.
- Add merge at the confirmed head and marking a draft ready. Read file text and build canonical file
  URLs for the changes view.
- Bind successful `tod_run` pull-request commands, direct `tod` shell commands, branch discovery
  after `git push`, and panel branch discovery to the Session so the native panel and row indicator
  show the pull request.
- Cover URL/remote mapping, status mapping, patch compatibility, actions, readiness, command
  selection, tool-result binding, and HTTP error handling with focused tests; update plugin docs
  and metadata.

## Capabilities

### Modified Capabilities

- `onedev-cli`: adds the OneDev pull-request forge provider and Session binding behavior while
  preserving the managed runtime, tools, settings, credentials, and security rules.

## Impact

- OneDev rows in profiles that enable the official forge bundle now register one forge provider for
  the configured OneDev host. The provider reads the same server URL, trust-certs file, and
  DSH-stored token as the CLI integration and never logs or returns the token.
- Sessions using OneDev gain the native Change requests panel and Session-row indicator. Optional
  DSH forge capabilities not implemented by OneDev (review threads, discussion activity, viewer
  lists, auto-merge, branch updates, check reruns, reviewer search) remain unavailable.
- Profiles without OneDev configuration still register no provider and keep the existing `tod`
  behavior unchanged.
