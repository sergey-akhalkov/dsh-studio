# @dsh-studio/plugin-remote-agents

Remote DSH agents cluster plugin (Host and Client), shipped disabled by default. When enabled it
exposes the cluster admin/setup surface; when cluster setup is configured it starts the cluster
service and shows the target-PC selector in New Session, the Cluster sidebar block, and the Remote
agents section for the bound lead session.

The plugin delegates shared transport, Raft/snapshots, pairing, owner-device proof primitives, node
adaptation and event/approval authority to [`@dsh-studio/mesh-core`](../mesh-core). It adds the
replicated task board, explicit placement and worker supervision, durable helper sessions,
owner-device administration, lead binding and the remote lead/helper session views.

Activation states, pairing, owner-device authority, approvals, backup/restore and first-version
limits are documented in [`docs/remote-agents.md`](../../docs/remote-agents.md).
