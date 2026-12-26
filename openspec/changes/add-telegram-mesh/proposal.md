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
- Authenticate every peer RPC with TLS and peer-id binding (mutual TLS with CN pinning in static
  mode). Do not add plaintext LAN mode or connector-only tokenless voters.
- Make automatic LAN mesh the default for a configured Telegram plugin. One configured PC discovers
  enabled PCs on the LAN, offers them to the owner as Telegram buttons, and encrypts credentials
  and the cluster roster to the selected PC. The setup enables the Telegram row by default; an
  enabled PC without credentials only advertises itself as joinable. `mesh: false` keeps the local
  bridge; an explicit `mesh` object keeps the advanced static certificate mode.
- Add learners and joint consensus to add owner-selected nodes as full voters, with voter lists and
  peer endpoints carried in replicated configuration entries. Automatic mode uses token-derived
  TLS-PSK; static mode keeps offline CA generation and `install.ps1 -TelegramMeshBundle`.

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
- Tests: bridge regressions; mesh model, router, connector, interaction, Hub, Raft membership,
  PSK/mTLS transport, discovery/enrollment and single-node runtime suites; an automatic three-PC
  integration test covering discovery, owner selection, credential transfer and failover.
- Docs and generated output: Telegram guide, plugin docs and README, locale, setup defaults, build outputs and the
  vendored setup bundle. The row stays disabled by default and mesh requires a machine-local
  profile on the first PC with bot credentials; added PCs receive credentials and membership
  automatically. Static mode still uses a profile `mesh` object and an offline bundle.
- Limitations: the Raft log has no snapshot compaction yet; membership is add-only; automatic
  discovery is IPv4 LAN broadcast and enrollment assumes a trusted LAN; the mesh UI is text-first
  and does not provide attachments or full GUI parity.
