# Telegram bridge

`@dsh-studio/plugin-telegram` (row `dsh-studio-telegram`) defaults to **automatic LAN mesh** when a
Telegram configuration is present. Every configured Host is a Connector, Raft voter and standby Hub;
one quorum-elected leader serves the shared bot and private forum group. One configured PC discovers
other PCs with the plugin on the LAN and offers them to the owner as buttons in Telegram; selected
PCs receive the bot token, owner id, chat id and cluster roster automatically and become full Hub
candidates. No template, certificate bundle, OpenSSL or profile edit is needed on added PCs.

Set `mesh: false` to use the original single-Host **local bridge**: one topic per root session,
assistant text and error notices, inline keyboards for questions and approvals, quoted GUI prompt
echoes, a General start notice with an **Open** action, prior-conversation import on selection,
`/new <idea>`, and topic routing. An explicit `mesh` object selects the advanced static
certificate-configured cluster documented below.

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
  written into fixtures. The instance id is a non-secret machine-local name, persisted in the state
  file. Only the owner inside the bound group is served; other senders and other chats are counted
  without their content.
- **Local bridge (`mesh: false`):** one instance is one bot, one private group, and one `instanceId`.
  Telegram allows one `getUpdates` consumer per bot: never share a token between independent local
  bridges. A second host on the same token warns, backs off, and keeps polling, and can lose
  updates, while the audience check cannot detect it — Telegram presents one bot and one owner, so
  both hosts can pass with two members. Two distinct bots in one group instead make the member count
  three, which the audience check refuses until one bot is removed. Each local-bridge machine gets
  its own bot, its own group, and its own instance id.
- **Automatic and static mesh:** the shared bot token is deliberately present on every voter; only
  the elected Hub polls Telegram. Automatic enrollment sends the token and owner/chat ids to a PC
  only after the owner selects it in Telegram. Automatic mesh RPC uses TLS-PSK with a key derived
  from that token (persistent credentials live in the Harness home), while the static certificate
  mode uses per-node mutual-TLS identities. See [LAN mesh mode](#lan-mesh-mode).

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
   The instance id is a non-secret name: 1–64 letters, digits, `.`, `_`, or `-`. It scopes the
   persisted binding.
4. Start or reload the Harness host. In automatic mesh mode the configured owner and chat are
   pre-bound and the audience check verifies the group before any delivery; in local bridge mode
   send `/start` in the group to persist the binding. Added PCs need no Telegram configuration:
   install/enable the plugin there and select the PC from the configured Hub in Telegram.

## Multiple machines

This section describes the local bridge selected with `mesh: false`. The default automatic mesh and
the advanced static certificate cluster are described under [LAN mesh mode](#lan-mesh-mode); in
mesh mode one shared bot and group serve all cluster machines instead.

One machine is one instance: exactly one bot token, one private group, and one `instanceId`. Never
share a bot token between machines. Telegram allows one `getUpdates` consumer per bot, so the second
host warns, backs off, and keeps polling, and can lose updates; Telegram also presents one bot and
one owner, so the audience check can pass on both hosts and cannot detect the shared token. The
bridge does not detect or close the other host's outbox.

A single polling bridge serving both groups is rejected as well: each machine would depend on the
other machine's host, routing would cross hosts, and the audience check would fail as soon as a
second distinct bot joins the group. Two distinct bots in one group make the member count three, and
delivery stays suspended until one bot is removed.

Each instance supplies all four machine-local values in its own profile override; a patch replaces
the whole `config` object, so restate every value:

```yaml
- id: dsh-studio-telegram
  disabled: false
  config:
    token: "<that machine's bot token>"
    ownerId: 123456789
    chatId: -1001234567890
    instanceId: "laptop"
```

Never copy the token or the `.dsh-setup-telegram.json` state file between machines.

## LAN mesh mode

With a Telegram configuration and no explicit `mesh` object, the plugin runs the automatic mesh;
`mesh: false` selects the local bridge, and a `mesh` object selects the static certificate mode.
Every mesh node runs a **Connector**, a Raft voter, and a hot-standby **Hub**. Only the elected
leader with a valid quorum lease polls Telegram and sends messages. The others keep their local DSH
sessions, report events and relay interactive requests; they never poll the shared bot.

### Requirements and limits

- One configured PC starts the cluster with the bot token, owner id, chat id, and an `instanceId`
  (default: computer name). Automatically joined PCs receive the same credentials from the active
  Hub after the owner selects them in Telegram; they need no bot token entry. Every voter stores
  the token. Use OS account and file permissions, and add only machines allowed to become Hub.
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
  Assistant messages use the same Markdown-to-Telegram-HTML formatting, splitting, and plain-text
  fallback as the local bridge. Direct GUI owner prompts are echoed once as a quoted
  `<blockquote>You: …</blockquote>` in the session topic; prompts admitted from Telegram are not
  echoed. Attachments, voice, tool-call/reasoning display, model switching, queue editing,
  unarchive, and fork/rename are not part of the mesh interface.
- The Raft log is durable but currently unbounded: it is not compacted or snapshotted. Back up the
  mesh state directory and add compaction before high-volume long-term use. Raft safety also
  assumes bounded clock drift and process pauses; the runtime enforces a handoff delay of at least
  `max(pollTimeoutSec + 5 s, leaseDurationMs + rpcTimeoutMs + 1 s)`.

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
- Old local-bridge state (`.dsh-setup-telegram.json`, its topic map and binding) is not migrated to
  the mesh state directory. To stay on the local bridge, set `mesh: false` in the profile patch.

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
  0.3.0-rc.5 `sessionQuery.readSession` API; archived rows are shown but are read-only.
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

An existing installation keeps its bot token, owner id, and group and adds an `instanceId`. The first
start adopts the stored binding once only when its bot id, owner id, and group id are all present and
match the configured values; the instance id is then written in place. A missing or mismatched
legacy identifier is not adopted: the old routing is retired, the journal entries settle from their
durable receipts (delivered or skipped), delivery stays suspended, and `/start` in the configured
group and instance is required. A stored binding that names a different instance is foreign and is
never adopted. A `/start` staged before this upgrade without an instance id is accepted only when the
stored binding was adopted for this instance; the chat id remains the security check.

Changing `instanceId` or `chatId` later suspends delivery to the stored and the configured binding
until `/start` rebinds the configured group and instance; the old binding's topic mappings, questions,
and journal settle before the new outbox starts. Thread ids are chat-scoped and never cross a group or
an instance. Changing the token (a new bot) or the owner resets routing and also requires `/start`.

## Behavior

- **Command menu.** Once the audience check verifies the bound group, the bridge publishes one command
  list for the served chat, so typing `/` lists these commands with their descriptions: `/start`
  (Bind this group and this machine instance to the bot), `/sessions` (List root sessions and link
  one to its topic), `/stop` (Stop the session linked to this topic), and `/new` (Start a new root
  session from General: `/new <idea>`). Publication is best-effort: a failure warns and is retried on
  the next verification, never closes delivery, and a rate-limited rejection waits for Telegram's
  retry deadline. The list is static and names only the commands the bridge serves.
- **Topics.** Every root session that runs a turn gets one forum topic, created lazily at the start of
  its first root turn, immediately before its first outbound content when no live topic exists yet,
  or when the owner selects it in `/sessions`; a session start, a title, or a `step/start` never
  creates one. The topic is renamed with a state icon (`⏳` working, `💤`
  idle, `📦` archived). Telegram documents no
  notification for an edit, but the member-side quiet-rename observation is still unverified; see
  Live verification. Subagent sessions and fork children get no topic. The name is truncated to Telegram's 128-character limit. Archive
  renames the topic and stops routing; a text send still queued or waiting for a retry is cancelled
  once its mapping is no longer active, and history stays. A topic Telegram reports missing is recreated
  once; a second failure is reported in `/sessions`. A topic created for `/new` is exempt from this
  automatic retry and is handled as described under New sessions. For an ordinary topic, if Telegram
  creates it but its response is lost, the automatic retry can create a duplicate; text sent to the
  unlinked copy is ignored. If that retry succeeds, select the session in `/sessions`, keep the topic
  that receives the confirmation, and delete the unlinked duplicate. If the retry outcome is unknown
  again, use **Retry topic** in `/sessions` first, then confirm the linked topic before deleting any
  duplicates. A session the bridge already knows is archived is skipped before it can reserve a group
  slot, and a failed mapping cancels a queued retry without losing its numeric thread id.
- **Titles.** Every observed event adopts the current host title on an existing active topic through
  the quiet rename path, keeping its `⏳`/`💤` marker; a missing, empty, or legacy stored
  `Session ...` fallback renders as `Untitled` in creation, retries, and renames, while a real title
  such as `Session timeout investigation` is preserved, never overwrites a real stored title, and is
  never renamed on an archived topic. After a reload the running turn is recovered from the session
  history, so an unmatched step never reports idle. A title edit skipped while delivery is suspended
  is retried on the next eligible event — even one with no fresh title — and the stored title updates
  only after Telegram accepts it. An older turn's end syncs a supplied title with the newer turn's
  working marker. Every ordinary title/marker edit rechecks the archive registry at dispatch; a
  session the workspace registry says archived gets none, and every dispatch/retry resolves only an
  active, unarchived mapping.
- **Notifications.** Each assistant text message is forwarded as one or more new messages in the
  session's topic as the event arrives, not batched at turn end, in order and once per assistant
  message; a message over `maxTextChars` is split into cap-bounded ordered parts. Only string text
  blocks are forwarded; tool calls, tool results, command payloads, and reasoning stay local. A
  completed turn sends exactly one completion when its final message is still unhandled; it does not
  repeat a message this turn already delivered, refused, or left with an uncertain transport outcome,
  and a turn that produced no assistant text still sends the fallback message once. Ending an
  outstanding older turn still sends its own fallback or error even below a newer closed-turn
  watermark, and an older end never clears a newer turn's open state, typing, or working marker; an
  older end still syncs a supplied title with the newer marker. A completion whose gate is closed at
  turn-end arrival is refused and not retained; one that was eligible at arrival but whose topic is
  missing or whose delivery closed before its handler is retained per turn, with its formatting, and
  drained once in turn order when the topic activates or delivery resumes, keeping the queue head
  while the mapping is inactive. An activation marker/typing follows the currently open turn. An
  error sends one message; a paired `agent/error` and turn-end error produce one, with a per-turn
  decision, while a suspended or late paired error is refused once (or ignored) and never retained.
  Status changes are renames; Telegram documents no notification for an edit, and the member-side
  quiet-rename observation is still unverified (see Live verification).
- **Start notice and history import.** A new root session sends exactly one General-topic notice
  naming its title (or `Untitled`) with one **Open** inline action whose `sel:<sessionId>` callback
  goes through the ordinary selection path; the notice creates no topic. It is skipped for a session
  the bridge creates for `/new`, a subagent or fork child, an archived session, a session with a live
  topic, and suspended delivery, and it is at-most-once in memory and not replayed after a restart.
  Selecting a root session creates or links its topic and imports the prior conversation in event
  order: each direct owner prompt with string text becomes one quoted `You:` message and each
  assistant text message uses the formatted delivery and split rules, up to the topic's exclusive
  history cutoff. Tool calls, tool results, command payloads, reasoning, commands, bridge-admitted
  prompts, and non-direct sources are never imported. A selection records the latest event sequence
  plus one; a topic created by a live trigger records that trigger's sequence, so a later selection
  imports only what precedes the live message and never repeats it; `/new` records zero. A topic
  without a cutoff behaves as zero, so topics that predate this change are not backfilled. A durable
  per-session import watermark is advanced before each send, so a repeated selection imports only
  events above it and a crash may skip the remaining events but never repeats a delivered one. A
  crash between the watermark write and the send can leave that one event undelivered for good; the
  next selection continues above the saved watermark. Imported prompts also claim the owner-echo
  watermark in that same write, so a later observation is not echoed again. A
  missing or failed history read warns once and leaves the confirmed topic linked; a failure during
  the import resumes above the watermark on the next selection, while a topic created without a
  readable cutoff is not backfilled later. Imported sends take the same group-queue slots as live
  traffic.
- **Formatted delivery.** Streamed assistant text and turn completions are sent as Telegram HTML:
  plain `&`, `<`, and `>` are escaped, and only complete, equal-width, word-bounded
  `**bold**`/`__bold__`, `*italic*`/`_italic_`, backtick code, triple-backtick fences, `~~strike~~`,
  HTTP(S) `[label](url)` links, and ATX `#`..`######` headings at a line start become entities. A
  heading renders as a bold line with its marker removed; `#hashtag`, an indented marker, and a
  marker inside a code fence, inline code, image, or link destination stay literal. Identifiers such
  as `MAX_TEXT_CHARS`, `**alpha__`, and `слово_раз_два` stay literal; crossed or unequal markers never
  produce a crossed entity; nested emphasis works in both orders; images stay literal as a whole span
  (balanced brackets allowed in alt text, and image syntax inside inline code stays code); a
  malformed destination (whitespace or a non-HTTP scheme) stays literal; a single-line triple-backtick
  fence keeps its body; a code-labeled link renders its visible code text as a single anchor entity
  with the full URL, and URLs may contain balanced parentheses. `maxTextChars` counts each part's
  visible text in Unicode code points, not the tags, and each part separately allows up to 4096
  visible UTF-16 units: a short label with a long URL survives, and genuinely oversized text is
  split into ordered parts at paragraph or line boundaries (with a hard split inside an unbreakable
  line), closing and reopening open entities per part. If Telegram rejects the entities, that part is
  retried once as plain text with the tags stripped, through the normal group queue. Approval,
  question, and notice messages are never formatted, including an error notice retained until its
  topic activates.
- **Owner echo.** Each direct prompt the owner types in the GUI is forwarded to its root session's
  topic as one new Telegram HTML message whose body is
  `<blockquote>You: <escaped owner text></blockquote>` with `parse_mode: HTML`. The `You:` label is
  added by the bridge; owner Markdown and literal HTML stay literal and display as typed. One echo is
  sent per direct prompt, in event order and before the assistant reply it produced, and it occupies
  one slot of the shared group queue. The bridge does not echo a prompt it admitted from Telegram
  itself (including a `/new` idea), a command, a retried prompt, a question reply, a tool result, a
  subagent or fork session, or anything observed while delivery is suspended or the topic is
  archived; a skipped echo is warned about once and never queued or replayed. A durable per-session
  watermark is claimed before the send and covers delivered and refused echoes, so an observer reload
  never repeats one; an echo claimed just before a crash may be lost and is never repeated. A
  Telegram parse rejection retries once as plain `You: <text>`, and an oversized echo is trimmed to
  the cap with the blockquote closed.
- **Questions and approvals.** A single single-select question resolves on the option press; a custom
  reply resolves a single-question call; a multi-select or multi-question call resolves on a complete
  batch. An approval-intent question shows its scope detail before any action and refuses free text.
  The first substantive answer from Telegram or the Web GUI wins; a late or superseded press is inert.
  An unanswered question expires after `questionTtlMs` and its replies become notices, never prompts.
  Approvals offer **Allow** and **Reject**, return `allowed-once` or `rejected`, fail closed after
  `approvalWaitMs` when no GUI client can answer, and lose their keyboard once decided.
- **Remote input and commands.** Text typed in a session's topic is admitted to that session through
  `sessionController.prompt` with `mode: 'queue'` and the turn's stable request id. `/stop` cancels
  the current turn only when the recorded turn is still current. `/sessions` opens the picker for
  root sessions; selecting a session without a topic creates and links it. Bare text in General
  never reaches a session — it opens the picker. `/new` is accepted only in the General topic and is
  described below. `/start` binds or re-verifies the group and instance.
- **New sessions.** `/new <idea>` is accepted only in the General topic; a session topic answers with
  "use the General topic" and creates nothing. The raw remainder after the command is the idea, so
  newlines survive, and an empty idea is a usage notice. The bridge calls the Host's
  `sessionController.create({})` with no requested session id, records the returned session id
  before creating the topic or admitting the idea, and links a forum topic for it. The idea is
  admitted with a `telegram-new-…` request id and is not echoed. The confirmation ("Session created
  and idea queued.") is sent in the new topic only after the idea's durable admission is verified;
  the new session is an ordinary root session in `/sessions`, the GUI, and the title/archive
  lifecycle. A host without the method answers with the honest refusal naming
  `sessionController.create`, and no session, topic, or retry is created. A definite create rejection
  sends one notice and creates nothing. An ambiguous create — a lost response, a timeout, or a restart
  after the request was journaled — sends one recovery notice in the General topic and settles: the
  bridge never creates the session again, never creates its topic, and never admits the idea, including
  after a restart; a possibly created session stays for the owner to resolve from `/sessions` or the
  GUI. A definite topic failure sends one notice, keeps the session listed, and creates no second
  topic. A `/new` topic whose creation outcome is unknown is persisted as owner-recovery-only: the
  bridge sends one recovery notice in the General topic, suppresses the automatic topic retry, and
  never creates a second topic automatically; the owner resolves a possible unlinked topic from
  `/sessions` or the panel's explicit retry. A replay verifies durable admission with the recorded
  session id and idea request id: `delivered` sends the confirmation without prompting again,
  `not-admitted` admits the idea with the same request id, `missing` is a terminal notice, and
  `unverified` stays staged without a second prompt. Admission and confirmation are separate phases:
  after a true flush the confirmation is claimed before its send; a crash after the flush but before
  the claim sends it once on replay, while a claimed confirmation or an unknown send outcome is never
  resent and settles with the outcome recorded unknown. The new session uses the Host's default
  project directory and default agent preset. The optional `/panel` new-session button is not
  included.
- **Durability.** Every authorized page action is staged durably before its first side effect, and
  every prompt is journaled with its exact text, resolved session id, target thread, request id, and
  the next uncommitted offset. The offset advances only across a contiguous prefix of settled updates
  and an entry retires only after the target session's flush resolves `true`. A vanished session or a
  permanently invalid request is consumed once and reported; a transient detach stays retryable. The
  inbound journal, offset, topic mappings, per-session owner-echo watermark, per-session
  history-import watermark, per-topic history cutoff, and `/new` creation/admission/topic/confirmation
  state are durable; the General start notice, the outbound queue of assistant messages, completions,
  and notices are memory only and are not replayed after a restart.
- **Rate limits and link previews.** New assistant-message, completion, notice, owner-echo, and
  imported-history sends, and their retries, share one group queue at about twenty messages per
  minute with `retry_after`; a 429 delays subsequent operations, and text over the cap is
  split into cap-bounded ordered parts, so a message of N parts costs N sends. Typing actions,
  topic-name edits, message edits, and topic creation send no new message and take no slot; they
  wait only for an explicit `retry_after` deadline. Command outcomes, the session panel, `/new`
  confirmations, question and approval cards, and question notices jump ahead of streamed text,
  owner echoes, and imported history in the same queue, in their own arrival order. A 429 from any
  call, including a swallowed callback answer or an audience check, pauses that same queue.
  Forwarding starts at the assistant event and is delivered as group slots allow, so a short turn
  can end while its text still waits; each streamed message and each split part consumes one slot,
  and a plain-text parse fallback reserves its own. A busy turn can therefore
  delay its own completion and error notices behind the queue; a gate close or an inactive mapping
  between parts keeps the delivered parts and cancels the rest instead of replaying them. A failed
  approval edit can leave the previous keyboard visible until a later edit succeeds. Every send and
  edit carrying session text disables link previews, so a URL in a session result triggers no
  Telegram-side fetch.

## Configuration

| Key              | Default       | Meaning                                                                                                                                    |
| ---------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`        | omitted       | Optional mirror switch; omit it. The setup enables the row, and an explicit `false` keeps the plugin inert                                 |
| `token`          | —             | Bot token from @BotFather; machine-local, never committed                                                                                  |
| `ownerId`        | —             | Numeric Telegram user id of the only human member                                                                                          |
| `chatId`         | —             | Numeric private forum group id (negative)                                                                                                  |
| `instanceId`     | computer name | Machine-local node name, 1–64 letters, digits, `.`, `_`, or `-`; automatic mesh derives it when omitted                                    |
| `pollTimeoutSec` | `30`          | `getUpdates` long-poll timeout, capped at 60                                                                                               |
| `debounceMs`     | `400`         | Reserved; currently unused — typed text is admitted immediately                                                                            |
| `maxTextChars`   | `3500`        | Per-part visible-text budget in Unicode code points; longer text is split, and each part separately allows up to 4096 visible UTF-16 units |
| `approvalWaitMs` | `120000`      | Bounded approval wait before the fail-closed outcome; clamped to 2147483647 ms                                                             |
| `questionTtlMs`  | `900000`      | How long an actionable question message stays answerable; clamped to 2147483647 ms                                                         |

Without a token, owner id, or chat id an enabled plugin makes no Telegram request: in automatic mode
it only advertises itself as joinable on the LAN; with `mesh: false` it logs one informational line
and stays inert. The local bridge routing state is `.dsh-setup-telegram.json` in the Harness home;
automatic mesh stores its enrollment in `telegram-mesh/auto/state.json` and its Raft/Connector state
under `telegram-mesh/`.

## Limits and troubleshooting

- Telegram keeps updates for at most 24 hours. A longer poll gap invalidates the audience
  verification; the outbox stays gated until the member-count, owner-membership, and
  bot-administrator checks pass again. If someone joined while the host was offline, remove them.
- A demoted bot stops receiving membership updates even though polling may continue. The bridge
  suspends the outbox on `my_chat_member` and requires fresh checks before resume.
- While delivery is suspended — an extra member, a changed chat id or instance id, or a failed
  audience check — assistant messages, owner echoes, and completions already suspended at turn-end
  arrival, are refused rather than queued, with a logged warning. A completion eligible at arrival
  whose dispatch gate closes is deferred to the retained queue instead. A message refused at arrival,
  at the first topic lookup, or at dispatch is not replayed after the gate reopens; only later
  messages are delivered.
- A 403, a network failure, or an ambiguous HTTP 5xx counts as handled: the bridge warns, and that
  message is not resent by a later duplicate event or by the turn-end completion. An uncertain outcome
  trades a possible lost message for never posting it twice; a refused owner echo is likewise claimed
  and never replayed.
- An agent error that arrives while delivery is suspended is refused once and not retained; a late
  agent error for an already-closed turn is ignored; interleaved pairs share one per-turn decision. A
  retained completion queue waits through a suspension and drains once, in turn order, after delivery
  resumes or its topic activates; an inactive resolver keeps the attempted head queued.
- The completion's duplicate suppression is in memory for the running observer. A mid-turn host reload
  can therefore repeat once the final assistant text, including text that was delivered, refused, or
  left uncertain before the reload: the inbound journal, topic mappings, owner-echo watermark, and
  history-import watermark are durable, but the outbound queue and handled-message identities are not.
  A General start notice missed by a restart is not replayed, while an imported message is never
  re-delivered: the topic cutoff and the import watermark are durable. A topic that predates this
  change has no cutoff and is not backfilled; a failed cold-history read leaves the linked topic empty
  and warns once, and a failure during the import resumes above the watermark on the next selection.
- A `409 Conflict` means another consumer polls the same bot: this host warns, backs off
  exponentially with jitter, and keeps polling. Two machines sharing one token are the deployment
  error that produces it; the audience check cannot detect the shared token because Telegram
  presents one bot and one owner, so both hosts can pass. Give each instance its own bot. A `401`
  stops polling once; a `403` means the bot lost group rights. The token is never printed.
- Telegram caps each message's visible text at 4096 UTF-16 units and a topic name at 128; each part
  separately allows up to 4096 visible units, while `maxTextChars` counts visible Unicode code points.
  The bridge splits streamed assistant text and completions into cap-bounded parts without cutting a
  tag, entity, or surrogate pair; it trims and marks a topic name and single-message actionable/notice
  text, trims an oversized owner echo to the cap with its blockquote closed, and an oversized question
  form is split into bounded messages with stable numbers and one call identity.
- If the bridge is configured in the setup layer, a profile `cordis.patch.yml` value still wins. Do
  not install the setup bundle and an individual plugin bundle for the same plugin.

## Live verification (pending)

The live transport spike (task 2.1) needs a real bot token, a private forum group, and the owner's
chat id, none of which is available in the implementation environment. These checks are implemented
but **not yet observed against Telegram**:

1. `createForumTopic` with a title at and above the 128-character limit.
2. `sendMessage` with `message_thread_id` reaching the right topic.
3. A quiet `editForumTopic` observed by a group member (no notification).
4. A topic reply arriving with `message_thread_id` and `reply_to_message`.
5. Ordinary group messages arriving with privacy mode enabled for an administrator bot.
6. `getChatMemberCount` and `chat_member` updates for a two-member group.

Run them once with the owner's bot before relying on the bridge. Until then the implementation, the
fake-server tests, and this documentation are the evidence; the live calibration outcome is open.

A packaged-host acceptance runs in the suite (`packages/plugin-telegram/test/acceptance.test.ts`):
it loads the vendored setup plugin in a throwaway `DSH_HOME` with synthetic credentials, rewrites
`fetch` for `api.telegram.org` to a local fake Telegram server, binds by `/start`, creates one
topic, and checks one completion send; it also announces a new root session in General, presses its
**Open** action, and checks the imported owner quote and assistant text. It exercises packaging and
routing, not the real bot; the itemized live checks above remain task 2.1.
