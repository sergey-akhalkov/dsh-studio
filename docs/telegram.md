# Telegram bridge

`@dsh-studio/plugin-telegram` (row `dsh-studio-telegram`) runs the Telegram mesh. Every configured
Host is a Connector, Raft voter and standby Hub; one quorum-elected leader serves the shared bot and
private forum group. One configured PC discovers other PCs with the plugin on the LAN and offers them
to the owner as buttons in Telegram; selected PCs receive the bot token, owner id, chat id and cluster
roster automatically and become full Hub candidates. No template, certificate bundle, OpenSSL or
profile edit is needed on added PCs. An explicit `mesh` object selects the advanced static
certificate-configured cluster documented below.

There is one implementation. The former single-Host local bridge (`mesh: false`) was removed; a
profile containing `mesh: false` is inert and logs that the mode was removed. Remove the `mesh: false`
line to use automatic LAN mesh. Old `.dsh-setup-telegram.json` local-bridge state is not used.

The setup bundle **enables** the row by default. A profile patch with `token`, `ownerId` and `chatId`
runs as a mesh member; `instanceId` defaults to the computer name. Without Telegram credentials the
plugin only announces itself on the LAN as joinable and waits for the owner to add it from a
configured Hub.

## Security model

- The served group contains **only the owner and the bot**. Before delivery is enabled after startup,
  a rebind, or a suspension lift, the bridge checks that the member count is two, that the configured
  owner is a member, and that the bot is an administrator. Any failed check keeps delivery suspended.
- The group must stay invite-only. Session text leaves the machine to Telegram; this is the transport
  the owner chooses. A member who joins a forum group can read existing history, and Telegram cannot
  retroactively hide it in forum mode. The bridge reports an extra member and suspends delivery, but
  it cannot revoke history that was already read.
- The bot token, owner id, and group id are machine-local secrets: never committed, logged, or
  written into fixtures. The instance id is a non-secret machine-local name. Only the owner inside
  the bound group is served; other senders and other chats are counted without their content.
- The shared bot token is deliberately present on every voter; only the elected Hub polls Telegram.
  Automatic enrollment sends the token and owner/chat ids to a PC only after the owner selects it in
  Telegram. Automatic mesh RPC uses TLS-PSK with a key derived from that token (persistent credentials
  live in the Harness home), while the static certificate mode uses per-node mutual-TLS identities.
  Inbound media files are additionally downloaded directly from Telegram's file endpoint by the
  Connector that owns the session, using that same shared token; the Hub remains the only consumer
  of update polling, outbound text, and outbound files. See [LAN mesh mode](#lan-mesh-mode).

## Setup

1. Create a bot with [@BotFather](https://t.me/BotFather) and keep its token private.
2. Create a **private** group with topics enabled. The only human member is the owner. Add the bot
   and make it an administrator with the **Manage Topics** right. An administrator bot receives
   ordinary group messages, so no privacy-mode change is needed.
3. On the PC that owns the cluster configuration, open **Plugins → dsh-studio → Components →
   Telegram bridge → Configure**. The native settings form saves the bot token (write-only), the
   owner's numeric user id, the group's numeric chat id (negative for a supergroup), and optional
   `instanceId` (defaults to the computer name) through the profile configuration editor; it
   restarts the Telegram plugin after saving. The row is enabled by default.

   The same settings can be written directly into the profile's `cordis.patch.yml`:

   ```yaml
   - id: dsh-studio-telegram
     disabled: false
     config:
       token: "<bot token from @BotFather>"
       ownerId: 123456789
       chatId: -1001234567890
       instanceId: "desk" # optional; defaults to the computer name
   ```

   A configuration patch replaces the whole config object, so restate any option you change. The
   placeholders above are not values: use the real machine-local numbers, and keep them out of Git.
   The instance id is a non-secret name: 1–64 letters, digits, `.`, `_`, or `-`.
4. Start or reload the Harness host. The configured owner and chat are pre-bound and the audience
   check verifies the group before any delivery. Added PCs need no Telegram configuration:
   install/enable the plugin there and select the PC from the configured Hub in Telegram.

Voice transcription uses DSH's built-in Voice Input bundle
(`@deepseek-ai/dsh-experimental-voice-input-bundle`) and its `speechToText` service; the installer
selects that optional bundle, and recognition needs a DeepSeek account sign-in or API key (the
automatic provider order prefers the DeepSeek cloud recognizer). File admission on the session's
machine needs DSH's `fileUploads` service, which the shipped Web app mounts.

## LAN mesh mode

Every mesh node runs a **Connector**, a Raft voter, and a hot-standby **Hub**. Only the elected
leader with a valid quorum lease polls Telegram and sends messages. The others keep their local DSH
sessions, report events and relay interactive requests; they never poll the shared bot.

### Requirements and limits

- One configured PC starts the cluster with the bot token, owner id, chat id, and an `instanceId`
  (default: computer name). Automatically joined PCs receive the same credentials from the active
  Hub after the owner selects them in Telegram; they need no bot token entry. Every voter stores the
  token. Use OS account and file permissions, and add only machines allowed to become Hub.
  Connector-only voters without a token are not part of this version.
- The group remains private with exactly the owner and the bot; the bot must be an administrator
  with **Manage Topics**. `/start` verifies member count, owner membership and bot administrator
  status; a membership update that breaks this rule suspends the binding. Membership and audience
  are rechecked on every new leadership term and at most every 60 seconds while active.
- Automatic membership starts with the one configured node, which elects itself. The active Hub
  discovers joinable PCs on the LAN and adds the owner-selected ones through a learner catch-up and
  joint consensus. With two voters both are needed for quorum; three tolerate one failure; five
  tolerate two. Membership is add-only: sleeping or retired machines still count as voters. Static
  mode lists its fixed voter set in every node's `mesh.peers`. Plain HTTP mode does not exist.
- Automatic mode uses TLS with a 256-bit pre-shared key derived from the shared bot token and a
  peer id bound into every RPC. Static mode uses the cluster bundle: a private CA, one mutual-TLS
  identity per node with `CN=<instanceId>` and host/IP SANs, and the installer copies only the
  local identity and writes the profile. Static mode requires a trusted client certificate whose
  CN equals the peer id and pins the server CN.
- The mesh supports text chat, root-session discovery and selection, `/new` with machine, workspace
  and preset selection, `/stop`, `/inbox`, relayed questions (buttons, custom reply for one
  ordinary single-select question, multi-select and multi-question Done batches), and approvals.
  Topics are quiet by default: intermediate assistant text and direct GUI prompt echoes are not
  sent, and a completed turn sends one completion carrying its final assistant text using the
  shared Markdown-to-Telegram-HTML formatting, splitting, and plain-text fallback (the existing
  no-text fallback still covers turns without assistant text, and a legacy silent turn-end without
  final text). Question and approval cards, session errors, command replies, and lifecycle notices
  remain immediate. `/verbose` in a session topic restores constant streaming: each assistant
  message is sent as it arrives and each direct GUI prompt is echoed once as a quoted
  `<blockquote>You: …</blockquote>` (prompts admitted from Telegram are never echoed). `/quiet`
  returns that topic to completion-only delivery. The mode is stored per topic in replicated Hub
  state, survives leader changes, restarts and title refreshes, is never admitted as a session
  prompt, and is ignored outside a session topic.
- **Inbound media.** A voice note, photo, animation/GIF, audio/video file, or document sent by the owner
  in a session topic is downloaded on the machine that owns the session and admitted as one normal
  user prompt. A voice note is decoded from OGG/Opus to canonical 16 kHz mono PCM16 WAV and
  transcribed through DSH's configured `speechToText` provider; the transcript is queued exactly
  like a message typed in the topic. PNG, JPEG, WebP, and GIF bytes are attached inline as image
  content, and every other file is stored through DSH file uploads and cited in the prompt by its
  receipt. A caption becomes prompt text. Telegram albums arrive as separate messages and therefore
  become separate prompts. The Bot API download limit is 20 MiB and the speech service accepts at
  most 120 seconds of audio; a refused or failed attachment produces a Telegram notice and nothing
  is queued. Media outside a session topic is refused.
- **Outbound files.** The agent can call the `telegram_send_file` tool with `file_path` and an
  optional plain-text `caption` to share a finished local artifact in the session's Telegram topic.
  GIF files are sent with `sendAnimation`; other files are sent as documents. The maximum upload is
  50 MiB. Source-code and obvious credential files (`.env`, private keys, certificates) are refused
  by extension. File bytes travel in bounded chunks over authenticated mesh RPC to the active Hub,
  which sends them only through its leader-lease gate; chunks stay in Hub memory and are never
  stored in Raft. A failed or unknown upload outcome is reported to the agent and is not retried
  automatically. The tool is available only in a live root session, and a call without an active
  runtime is refused. While that runtime is active the plugin also registers an always-on
  `dsh-studio:telegram-bridge` prompt section (at most 600 UTF-8 bytes) telling agents that
  root-session replies mirror to Telegram and to send finished HTML reports or pages, GIFs,
  screenshots, images, and PDFs with `telegram_send_file` before ending the turn, because
  `present` alone does not send files to Telegram. The tool description carries the same artifact
  list and caveat whenever the tool is registered, and the working-principles fallback contract has
  one equivalent rule conditioned on `telegram_send_file` availability.
- The Raft log is durable but currently unbounded: it is not compacted or snapshotted. Back up the
  mesh state directory and add compaction before high-volume long-term use. Raft safety also
  assumes bounded clock drift and process pauses; the runtime enforces a handoff delay of at least
  `max(pollTimeoutSec + 5 s, leaseDurationMs + rpcTimeoutMs + 1 s)`.
- Telegram media download is limited to 20 MiB, upload to 50 MiB, and voice recognition to 120
  seconds. A missing Voice Input bundle or DeepSeek credential refuses a voice note with a notice;
  it does not fall back to sending raw audio to the model. The source-code filter is extension-based:
  renamed or archived source files are not detected.

### Automatic cluster setup (default)

One PC, the **Hub owner**, is configured once with the bot token, `ownerId`, and `chatId` in its
profile patch. No `mesh` block is needed. On every other PC, install the setup (or the Telegram plugin
bundle) and enable the plugin; **do not enter the bot token there**. The setup enables the Telegram
row by default. That PC only advertises itself as joinable on the LAN.

1. Start the configured Hub PC. The plugin binds the configured chat automatically after the audience
   check and listens on TCP `43170` for mesh RPC and UDP `43171` for discovery.
2. On each other PC, start the Harness with the Telegram plugin enabled and no Telegram credentials.
   The plugin listens on TCP `43172` for enrollment and broadcasts a joinable announcement on UDP
   `43171` every 1.5 seconds.
3. When the active Hub receives a joinable announcement, it sends the owner a Telegram message:
   `Found PCs with the Telegram plugin on the LAN` with one button per PC. Tap the PCs you want to
   add. Nothing is added without that selection.
4. For each selected PC the Hub encrypts the bot token, `ownerId`, `chatId` and the current cluster
   roster to that PC's announced X25519 key. The PC decrypts them, saves them under
   `$DSH_HOME/telegram-mesh/auto/state.json` (owner-only file permissions where supported), starts its
   mesh runtime and announces itself as a member. The Hub catches the new node up on the Raft log,
   then adds it through a learner phase and joint consensus. All nodes receive the new voter list
   and peer addresses in the replicated configuration entry; the new node becomes a full Hub
   candidate and Connector.
5. The Hub confirms the addition in Telegram. On later restarts the new PC reads its saved
   credentials and Raft state and rejoins without profile changes or user input. When the leader
   leaves, any voter can win the next election and poll Telegram; this is covered by the automatic
   three-node test.

The same process applies to any later PC that becomes visible while an active Hub is running. An
announcement is only a hint: membership changes only through the leader and the Raft log.

Requirements and caveats:

- All cluster PCs must be on the same reachable LAN (or broadcast domain) and allow UDP `43171`,
  TCP `43170`, and TCP `43172` during enrollment through their firewall. Discovery uses IPv4
  broadcasts; routers that block broadcasts or isolate clients prevent discovery.
- Automatic mode uses TLS-PSK for peer RPC: the 256-bit key is derived from the shared bot token,
  and every RPC binds the peer id in the authenticated header. There are no certificate files or
  OpenSSL command on any PC. Every voter can derive the same key, so a compromised voter can
  impersonate another peer; the bot token is already shared by every voter. For per-node
  certificates and CN pinning use the static certificate mode below.
- The advertised LAN address prefers a real private Wi-Fi/Ethernet interface over VPN, WSL/Hyper-V
  and point-to-point adapters. If a multi-homed PC still picks the wrong address, set
  `DSH_TELEGRAM_MESH_ADVERTISE_HOST` to its LAN IP before starting the Harness.
- Enrollment trusts the joining PC's LAN announcement (address and X25519 public key) and the
  owner's Telegram selection. A passive LAN observer cannot read the encrypted bundle, but an active
  attacker on the LAN could race or substitute an announcement. Run automatic enrollment only on a
  trusted LAN; use static mTLS mode on hostile networks.
- Membership is add-only and every voter counts, including a sleeping or removed machine. Two
  voters need both for quorum; three tolerate one failure; five tolerate two. During the short
  joint-consensus transition an old majority must be reachable, so a leader failure while adding a
  voter can pause the cluster until that majority returns.

### Advanced: static certificate mesh

An explicit `mesh` object selects the static membership mode with per-node certificates. It needs a
machine-local template and a generated bundle; none of this is needed for the default automatic
mode above.

On one trusted admin machine, write a machine-local cluster template outside Git. The template names
every computer and contains the shared bot credentials. `computerName` is the Windows computer name
(`$env:COMPUTERNAME`); the installer uses it to choose the local node automatically. `host` is the
address peers use to reach that node; `ip` is optional when `host` is a DNS name and becomes an
additional IP SAN.

```json
{
  "schema": 1,
  "clusterId": "home-lab",
  "telegram": {
    "token": "<shared bot token>",
    "ownerId": 123456789,
    "chatId": -1001234567890
  },
  "defaults": { "listenHost": "0.0.0.0", "listenPort": 43170, "pollTimeoutSec": 5 },
  "nodes": [
    {
      "id": "desk",
      "host": "desk.lan",
      "ip": "192.168.1.10",
      "computerName": "DESKTOP-AAA",
      "label": "Desk PC"
    },
    {
      "id": "laptop",
      "host": "laptop.lan",
      "ip": "192.168.1.11",
      "computerName": "LAPTOP-BBB",
      "label": "Laptop"
    },
    {
      "id": "studio",
      "host": "studio.lan",
      "ip": "192.168.1.12",
      "computerName": "STUDIO-CCC",
      "label": "Studio"
    }
  ]
}
```

Generate the bundle once. The generator needs Node.js 24 and `openssl` on this admin machine only
(on Windows the Git for Windows or OpenSSL-Win64 copy is also found in its default location, or
set `OPENSSL_BIN`). It generates a fresh P-256 cluster CA, one P-256 key and CA-signed certificate per
node with `CN=<id>`, `extendedKeyUsage=serverAuth,clientAuth` and host/IP SANs. The CA private key
stays temporary and is never written into the output directory.

```powershell
node scripts/telegram-mesh-cluster.ts init --config .\telegram-mesh-cluster.json --out <bundle-dir>
node scripts/telegram-mesh-cluster.ts verify --out <bundle-dir>
```

Then run the normal setup installer on every PC with the same bundle directory:

```powershell
.\install.ps1 -TelegramMeshBundle <bundle-dir>
```

The installer matches `$env:COMPUTERNAME` against each node's `id` or `computerName`. If several
names match or none matches, pass `-TelegramMeshNode <id>`. It copies only `ca.crt`, that node's
`node.crt` and `node.key` into `$DshHome\telegram-mesh\identity\<id>`, creates a per-node state
directory, and writes one marked `dsh-studio-telegram` block into the profile's
`cordis.patch.yml`. Re-running the installer replaces that managed block in place and is
idempotent; a manually authored `dsh-studio-telegram` row is never overwritten. Existing profile
files are backed up first. No CA key is needed on any installed PC.

The static block written by the installer for node `desk` has this shape:

```yaml
- id: dsh-studio-telegram
  disabled: false
  config:
    token: "<shared bot token>"
    ownerId: 123456789
    chatId: -1001234567890
    instanceId: "desk"
    pollTimeoutSec: 5
    mesh:
      label: "Desk PC"
      listenHost: "0.0.0.0"
      listenPort: 43170
      caFile: "<local path>/mesh-ca.crt"
      certFile: "<local path>/desk.crt"
      keyFile: "<local path>/desk.key"
      stateDir: "<local path>/telegram-mesh-state"
      peers:
        - id: "laptop"
          host: "laptop.lan"
          port: 43170
        - id: "studio"
          host: "studio.lan"
          port: 43170
```

Optional timing keys are `heartbeatIntervalMs` (default 250), `electionTimeoutMs` (2000),
`leaseDurationMs` (1500), `handoffDelayMs` (raised automatically to the Telegram safety minimum),
`rpcTimeoutMs` (1500 for Raft RPCs), `questionTtlMs` and `approvalWaitMs`. Election timeout must be
at least the lease duration. `listenPort: 43170` is an example; choose one reachable port and allow
it through the LAN firewall on every node. Static mode still requires `/start` to bind its group
and uses mutual TLS with certificate CN pinning.

The bundle contains the bot token and the private keys of all not-yet-installed nodes. Keep it on an
access-controlled share, do not commit it, and delete it after the nodes are installed. To verify the
generated identities independently, run `node scripts/telegram-mesh-cluster.ts verify --out <bundle>`.
The static three-node integration test starts three real mesh runtimes over mutual TLS, checks that
only one Hub polls Telegram, stops that Hub, and verifies that a survivor is elected and takes over:

```powershell
pnpm exec vitest run packages/plugin-telegram/test/mesh-cluster-runtime.test.ts
```

The automatic three-node test covers LAN discovery, owner selection, encrypted credential transfer,
Raft membership growth and failover to a newly joined PC:

```powershell
pnpm exec vitest run packages/plugin-telegram/test/mesh-auto-runtime.test.ts
```

### Behavior and commands

- **Binding.** Send `/start` in the private group. The active Hub verifies the audience and commits
  the binding to replicated state. Before binding, only `/start` and audience membership updates
  are acted on; other updates are consumed without content routing.
- **Machines and sessions.** `/machines` queries every configured peer's Connector for online
  status and lists its projects/presets counts. `/sessions` queries all online peers, groups root
  sessions by machine and pages eight at a time. Cold sessions are read through the installed DSH
  `sessionQuery.readSession` API; archived rows are shown but are read-only.
- **New session.** Bare `/new` opens a three-step picker: machine → workspace or host default
  directory → agent preset or host default. The next plain text message in the chat is the idea.
  `/new @machine <idea>` and `/new <idea>` create immediately using host defaults; `/new <idea>`
  targets the current Hub's own machine. Creation uses a deterministic per-request session id and a
  durable Connector command ledger, so a repeated request after a lost response returns the same
  session instead of creating another.
- **Topic routing.** Selecting a session creates one forum topic for `(machineId, sessionId)`.
  Text in that topic is admitted only to that machine and session. `/stop` sends a per-request
  idempotent cancellation to the same machine; DSH keeps the queued inbox, so `/stop` cancels only
  the current turn. An archived session rejects new prompts.
- **Messages and echoes.** By default a session topic is quiet: intermediate assistant text is not
  sent while a turn runs, and a completed turn sends one completion with its final assistant text
  as HTML-rendered Telegram messages with the shared Markdown subset, visible-character splitting,
  and a plain-text fallback if Telegram rejects the entities. `/verbose` in the topic restores
  constant streaming: each assistant message arrives as it is produced and each direct prompt typed
  in the GUI is echoed once in that topic as `<blockquote>You: <escaped text></blockquote>` before
  the assistant reply it produced. `/quiet` returns the topic to completion-only delivery. Prompts
  admitted from Telegram, commands (including `/verbose` and `/quiet`), replies to question cards,
  and non-owner sources are not echoed; a prompt observed while the topic is archived is skipped.
  The echo is one message and is trimmed with its blockquote closed when oversized. Questions,
  approvals, errors, command replies, and lifecycle notices are delivered immediately in both
  modes.
- **Questions and approvals.** A question or approval remains authoritative on its node. The node
  reports it to the Hub and polls for a decision; the owner presses a button or quotes the card with
  a custom reply. Single-select resolves immediately. Multi-select and multi-question forms toggle
  and finish on **Done** only when every question has a selection. Free text is refused for
  approval cards and approval-intent questions, and can answer only one ordinary single-select
  question. The first substantive answer from the local GUI or Telegram wins. Expiry closes the
  card; approvals fail closed. If the node process dies, its approval cannot be granted and times
  out; if only the Hub leader changes, the node reconnects and the new leader continues the card.
- **Inbox.** `/inbox` lists unresolved questions, approvals, session errors and delivery outcomes
  marked unknown/failed. An outgoing message whose Telegram send outcome was lost after a leader
  change is not retried automatically; this trades a possible missing message for not posting it
  twice.

### Leader safety and failover

The Raft core persists term, vote, log and commit index before use, elects one leader per majority
quorum, and exposes an active leader lease only after winning the election, waiting the handoff
delay, and maintaining recent majority contact. Every Telegram call passes through one gate that
captures the lease term/epoch before the call and requires the same lease after it. A lease change,
quorum loss or unload aborts the in-flight long poll and blocks sends, edits and callback answers.

Incoming Telegram pages are first committed to Raft with the next fetch offset; the fetch offset is
advanced only by that committed entry. A new leader polls from the committed offset. Connector
commands carry a stable `requestId` and are deduplicated locally. Outbox items are claimed in the
replicated state before sending; a later leader marks old `sending` items as unknown and reports
them in `/inbox` rather than resending. A new leader waits at least the old poll window before
becoming active. Two nodes do not form a failover quorum; no majority means no active Hub and the
phone cannot control the cluster until quorum returns.

## Migrating an existing installation

Remove `mesh: false` from an old local-bridge profile and keep the token, owner id, chat id and
optional instance id. The automatic mesh starts with this node as the first voter. Old
`.dsh-setup-telegram.json` state is unused; `telegram-mesh/` holds the mesh state. Static certificate
profiles keep their `mesh` object and need no migration.

## Configuration

| Key              | Default       | Meaning                                                                                                      |
| ---------------- | ------------- | ------------------------------------------------------------------------------------------------------------ |
| `enabled`        | omitted       | Optional switch; omit it. The setup enables the row, and an explicit `false` keeps the plugin inert          |
| `token`          | —             | Bot token from @BotFather; machine-local, never committed                                                    |
| `ownerId`        | —             | Numeric Telegram user id of the only human member                                                            |
| `chatId`         | —             | Numeric private forum group id (negative)                                                                    |
| `instanceId`     | computer name | Machine-local node name, 1–64 letters, digits, `.`, `_`, or `-`; derived from the computer name when omitted |
| `pollTimeoutSec` | `30`          | `getUpdates` long-poll timeout, capped at 60; the mesh hub uses at most 10                                   |
| `approvalWaitMs` | `120000`      | Bounded approval wait before the fail-closed outcome; clamped to 2147483647 ms                               |
| `questionTtlMs`  | `900000`      | How long an actionable question message stays answerable; clamped to 2147483647 ms                           |
| `mesh`           | automatic     | Omit for automatic LAN mesh; an object selects static certificate mesh with per-node TLS                     |

Without a token, owner id, or chat id an enabled plugin makes no Telegram request: it advertises
itself as joinable on the LAN and waits for enrollment. Automatic mesh stores enrollment in
`telegram-mesh/auto/state.json` and Raft/Connector state under `telegram-mesh/`. `mesh: false` is
rejected as a removed mode.

## Limits and troubleshooting

- Telegram keeps updates for at most 24 hours. A longer poll gap invalidates the audience
  verification; the outbox stays gated until the member-count, owner-membership, and
  bot-administrator checks pass again. If someone joined while the host was offline, remove them.
- A demoted bot stops receiving membership updates even though polling may continue. The bridge
  suspends the outbox on `my_chat_member` and requires fresh checks before resume.
- Only the elected Hub must poll a shared bot. A `409 Conflict` means another process is polling the
  same token; the Hub warns, backs off with jitter, and keeps polling. Never run a separate bot
  poller on a cluster token: the audience check cannot detect the second consumer because Telegram
  presents one bot and one owner. A `401` stops polling once; a `403` means the bot lost group rights.
  The token is never printed.
- Telegram caps each message's visible text at 4096 UTF-16 units and a topic name at 128. Assistant
  text is rendered as the supported Markdown subset and split into ordered parts within a
  3900-visible-character budget; tags and entities are never cut, open entities close at a part
  boundary and reopen in the next part, and a Telegram entity parse failure retries once as plain
  text. Owner echoes are single messages, trimmed to the budget with the blockquote closed.
- A failed send with an unknown outcome is recorded as unknown and reported in `/inbox`; it is not
  retried automatically after a leader change. A definitive 403 or network failure warns and is not
  resent by a duplicate event.
- A leader change aborts the in-flight long poll and fences old in-flight Telegram calls. A new
  leader waits at least the old poll window before polling. Two voters need both alive; three
  tolerate one failure; five tolerate two.
- The Raft log is durable but unbounded. Back up the mesh state directory and add compaction before
  high-volume long-term use.
- Rolling upgrade: `topic.patch` is a new replicated command sent by title refresh, pin updates,
  and `/verbose` or `/quiet`. Upgrade every Hub voter before any new node becomes leader or emits a
  patch: update followers first and the old leader last, or stop all nodes for a stop-the-world
  upgrade. Old followers do not recognize `topic.patch`; their state machine yields no state for
  the unknown command, corrupting the replica. An old leader can overwrite title, pin, or
  verbosity through a stale `topic.bind`; do not use `/verbose` or `/quiet` in a mixed cluster. An
  old leader keeps the pre-change streaming default and may admit an unrecognized
  `/verbose` or `/quiet` in a session topic as a prompt. Existing topics have no stored mode and
  become quiet automatically; `/verbose` opts a topic in after the upgrade.
- If the bridge is configured in the setup layer, a profile `cordis.patch.yml` value still wins. Do
  not install the setup bundle and an individual plugin bundle for the same plugin.
