# @dsh-studio/plugin-remote-agents

Remote DSH agents cluster plugin (Host and Client), shipped disabled by default. When enabled it
exposes **Settings → Remote agents**; when cluster setup is configured it starts the cluster service
and exposes paired PCs and their real workspaces and sessions inside stock Workspaces and
Conversation through the version-pinned native service bridge (immediate native fallback on an
incompatible DSH). Native New Session routes to the owning PC workspace, and remote sessions
support attachments, fork, archive/pin/reorder, cross-PC search, models/presets, commands and
queue/steer; native and remote lead/helper sessions add **Remote subordinary agents** / **Lead
agent** Session panel sections.

The plugin delegates shared transport, Raft/snapshots, pairing, owner-device proof primitives, node
adaptation and event/approval authority to [`@dsh-studio/mesh-core`](../mesh-core). It adds the
replicated task board, explicit placement and worker supervision, durable helper sessions,
owner-device administration, lead binding, the Host remote read model, the plugin-owned loopback
WebAuthn owner page, pending interruption bridge and the Workspaces-first Client.

Activation states, pairing, owner-device authority, approvals, backup/restore and first-version
limits are documented in [`remote-agents.md`](../../remote-agents.md).
