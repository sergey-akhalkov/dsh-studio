# Proposal

## Why

OpenSpec work currently starts from a chat session, while work items already live in GitHub and OneDev issues and their results in pull requests. Scaling development needs issue labels to start and resume the existing OpenSpec workflows without losing the single-session context, duplicating sessions or work, or weakening the independent review and owner-merge gates.

## What Changes

- Add the opt-in Host-only plugin `@dsh-studio/plugin-openspec-issues`. It binds an explicit tracker repository or project to one registered workspace, target branch and agent preset.
- Run a deterministic Host timer instead of an LLM automation: one coalesced scan per binding, defaulting to 300 seconds, with incremental reads, overlapping windows and a periodic full reconciliation. Idle scans create no session or model turn.
- Keep one durable lead session per tracker issue for the whole change lifecycle. A durable work-item marker, deterministic session identity, per-item job queue and idempotent publication outbox prevent duplicate sessions, prompts, comments, labels and pull requests across scans, concurrent triggers and restarts.
- Add explicit human intent labels `openspec-explore`, `openspec-propose`, `openspec-apply` and `openspec-archive`; the plugin owns only its phase review, done and attention labels. New human discussion in an active review phase resumes the same lead session, which updates the existing summary, artifact or pull request and answers the relevant discussion.
- Reuse the packaged OpenSpec Explore, Propose, Apply and Archive workflows unchanged. Plan and implementation remain separate pull requests; independent spec, lane and integration reviews, owner merges, release verification and issue closeout keep their existing rules. The plugin never merges, releases, approves its own work or creates the next phase on its own.
- Add GitHub and OneDev adapters with separate bot credentials, provider-declared capabilities and idempotent issue, comment, label, artifact and pull-request operations. Markdown is the required result; active HTML is published only through a provider attachment or hosting capability that the adapter can actually use.
- Ship the bundle opt-in and disabled by default. Adding it changes the generated setup inventory; it does not enable scans, timers, tools that create sessions, or external writes until an owner configures a valid binding.

Out of scope: distributed ownership or automatic failover between coordinators, mirroring one issue between GitHub and OneDev, more than one primary repository per issue, a dashboard or credential settings interface, automatic merge or release, and changes to the existing OpenSpec skill content or delivery gates.

## Capabilities

### New Capabilities

- `openspec-issue-orchestration`: configured bindings, deterministic reconciliation, durable work identity, one lead session per work item, serialized jobs, idempotent provider writes, recovery, ownership and explicit operator controls.
- `openspec-issue-workflow`: tracker label protocol, phase publication and comment loops, merge-driven completion, preservation of OpenSpec review and human gates, and issue closeout independence.

### Modified Capabilities

None.

## Impact

- New package `packages/plugin-openspec-issues/**` with Host code, provider adapters, durable state, publication tools and tests.
- `packages/setup/defaults.yml` and generated setup patches/vendored package files for an opt-in disabled row.
- DSH session, tool, credential and timer services already present in the supported runtime; no upstream DSH API is required.
- External systems: configured GitHub or OneDev projects, their issues and pull requests, and owner-provisioned bot accounts. No live provider calls or tokens are added to the repository or tests.
- No change to `@dsh-studio/plugin-openspec`, existing tracker CLI tools, OpenSpec delivery guidance, release closeout, or existing issue triage behavior.
