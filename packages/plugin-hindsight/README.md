# Hindsight memory

The plugin owns a private Hindsight runtime and exposes a stable loopback gateway for the official
`@vectorize-io/hindsight-coding-agents` DSH client.

## Gateway and standalone defaults

- The gateway binds only `127.0.0.1` on a private loopback port. Memory requests are limited to the
  allowlisted bank memory routes; administrative, transfer and webhook routes are not proxied.
- The effective upstream config is generated before the official module is imported. Top-level,
  `harnesses.dsh`, `paths` and `banks` connection fields all point at the gateway; legacy API tokens
  and remote endpoints are stripped while non-connection preferences are preserved.
- Without a configured Remote Agents cluster, Hindsight runs standalone against the dedicated
  durable `standalone/home` and `standalone/data` store. A first start creates it once; later starts
  verify and reopen the same store without a Git remote, and a corrupt, locked or unreadable store
  reports unavailable without creating an empty replacement.
- Cluster writers use a fresh isolated per-activation home/data directory and never open, merge or
  fall back to standalone data. Hindsight listens only on loopback; idle timeout and upstream
  automatic updates are disabled.

Machine-local runtime, instance, port and store paths stay outside replicated cluster settings.
