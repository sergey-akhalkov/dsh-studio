# Proposal

## Why

The existing Telegram bridge is a single-Host text remote. Each machine needs its own bot and
private forum group, so the phone has no unified view of sessions and cannot choose a machine when
creating work. An audit also found that the bridge called an invented cold-session API, let one
retryable prompt block unrelated sessions, and suppressed a concurrent GUI session's start notice.

## What Changes

- Adapt cold-session discovery, history import, late questions and replay verification to the
  installed DSH 0.3.0-rc.5 `sessionQuery.readSession` contract.
- Keep drain progress independent between sessions while preserving per-session prompt order, and
  correlate `/new` start-notice suppression with its own returned session.
- Add an opt-in `mesh` mode to the same Telegram row. Every configured Host runs a Connector, a
  static Raft voter and a standby Hub without a second package or row.
- Elect one active Hub per quorum. The active leader holds a monotonic leased epoch; a single gate
  fences Telegram polling, sends and edits before and after I/O. Incoming Telegram pages and
  outbox intents are committed to replicated state before the visible external step.
- Expose one private forum group across machines: `/machines`, machine-grouped `/sessions`, a
  `/new` machine/workspace/preset wizard, topic prompts, `/stop` and `/inbox`.
- Relay user questions and approvals as durable Hub cards while keeping the live request,
  first-answer arbitration and authority on the owning node.
- Authenticate every peer RPC with mutual TLS and certificate-CN matching. Do not add plaintext
  LAN mode, dynamic membership, or connector-only tokenless voters.
- Generate the per-cluster CA and per-node certificates offline from one template, and have
  `install.ps1 -TelegramMeshBundle` select the local node, install its identity and write the
  managed profile block automatically on each computer.

## Capabilities

### New Capabilities

- `telegram-mesh`: symmetric Connector/Hub roles, quorum leadership fencing, replicated state,
  unified Telegram routing and node-authoritative interactive requests.

### Modified Capabilities

- `telegram-bridge`: cold sessions use the installed `readSession` API, retryable prompts do not
  block other sessions, and `/new` announcement suppression is correlated with its own session.

## Impact

- Package sources: `packages/plugin-telegram/src/host/mesh/**`, plus the existing bridge, entry,
  config and surfaces.
- Tests: bridge regressions and mesh model, router, connector, interaction, Hub, Raft, transport
  and single-node runtime suites.
- Docs and generated output: Telegram guide, plugin docs and README, locale, build outputs and the
  vendored setup bundle. The row stays disabled by default and mesh requires a machine-local
  profile `mesh` object with bot credentials and TLS files; the installer provisions that object
  from an offline cluster bundle without manual OpenSSL or profile editing.
- Limitations: the Raft log has no snapshot compaction yet; membership and LAN peer addresses are
  static; the mesh UI is text-first and does not provide attachments or full GUI parity.
