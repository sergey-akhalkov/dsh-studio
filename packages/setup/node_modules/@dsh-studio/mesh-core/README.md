# @dsh-studio/mesh-core

Shared internal library for DSH cluster plugins: authenticated encrypted peer transport and peer
identity binding, LAN discovery hints, independent per-PC pairing and revocation, pluggable
authorization policies, owner-device trust/proof primitives, Raft leadership with lease fencing,
snapshots and log compaction, durable file storage with verified legacy backup/restore, a
generalized DSH node adapter, a bounded durable event queue and the worker question/approval
authority.

The package is imported directly by `@dsh-studio/plugin-telegram` and
`@dsh-studio/plugin-remote-agents`. It is not a DSH bundle row, profile bundle selection or Cordis
service, and it has no Telegram dependency. The compiled `dsh-mesh-restore` entry point verifies and
atomically restores a pre-compaction legacy Raft backup without a source checkout.

See [`docs/remote-agents.md`](../../docs/remote-agents.md) for cluster and restore documentation and
[`docs/telegram.md`](../../docs/telegram.md) for the Telegram migration behavior.
