# Spec Delta

## ADDED Requirements

### Requirement: Topic verbosity control

The bridge SHALL store a per-topic delivery mode in replicated Hub topic state, quiet by default.
`/verbose` in a session topic SHALL enable verbose streaming for that topic and `/quiet` SHALL
return it to completion-only delivery; the bridge SHALL confirm the new mode in that topic. The
mode SHALL survive leader changes and restarts, persist when the topic title changes, and MUST NOT
affect another topic or another session.

#### Scenario: Verbose enables streaming for its topic

- **WHEN** the owner sends `/verbose` in a root session's topic
- **THEN** the stored topic mode becomes verbose, a confirmation is sent in that topic, and later
  assistant messages stream there as they arrive

#### Scenario: Quiet is the default

- **WHEN** a session topic has no stored mode
- **THEN** it is quiet: intermediate assistant text and GUI prompt echoes are not sent, while turn
  completions, question and approval cards, session errors, command replies, and lifecycle notices
  such as an archive notice remain immediate

#### Scenario: Quiet restores completion-only delivery

- **WHEN** the owner sends `/quiet` in a verbose topic
- **THEN** the stored topic mode becomes quiet, a confirmation is sent, and the next turn delivers
  only its final completion

#### Scenario: Topic modes are independent

- **WHEN** one topic is verbose and another is quiet
- **THEN** only the verbose topic streams intermediate assistant text and the quiet topic stays
  completion-only

#### Scenario: Mode survives leader change or restart

- **WHEN** the Hub leadership changes or the host restarts after `/verbose`
- **THEN** the stored topic mode is restored and the new leader delivers that topic in verbose mode

#### Scenario: Mode survives title refresh

- **WHEN** the topic title is refreshed after `/verbose`
- **THEN** the verbose mode is kept

### Requirement: Agent artifact prompt guidance

While its runtime is active, the bridge SHALL register an always-on prompt section of at most 600
UTF-8 bytes telling agents that root-session replies mirror to Telegram and that finished HTML
reports or pages, GIFs, screenshots, images, and PDFs SHALL be sent with `telegram_send_file`
before ending the turn because `present` alone does not send them. The tool description SHALL name
those artifacts and the same caveat.

#### Scenario: Agent is told to share finished artifacts

- **WHEN** the bridge runtime is active
- **THEN** the assembled system prompt tells the agent that replies mirror to Telegram and to send
  finished HTML reports or pages, GIFs, screenshots, images, and PDFs with `telegram_send_file`
  before ending the turn, and the tool description carries the same artifact list and the
  `present` caveat

#### Scenario: No bridge runtime adds no prompt section

- **WHEN** the plugin is enabled only as a joinable LAN node and no bridge runtime is wired
- **THEN** the plugin registers no Telegram prompt section; only that section is runtime-gated

#### Scenario: Prompt section stays within its budget

- **WHEN** the Telegram prompt section is assembled for an active bridge runtime
- **THEN** its text is at most 600 UTF-8 bytes

### Requirement: Fallback contract artifact rule

The always-on working-principles fallback contract SHALL include one rule telling agents to send
finished HTML reports, GIFs, screenshots, and other user-facing files to the user's Telegram topic
when `telegram_send_file` is available.

#### Scenario: Fallback contract carries the artifact rule

- **WHEN** the working-principles fallback contract is assembled
- **THEN** it tells the agent to send finished HTML reports, GIFs, screenshots, and other
  user-facing files to the user's Telegram topic when `telegram_send_file` is available

## MODIFIED Requirements

### Requirement: Completion and error notifications

Each completed root-session turn with an eligible final assistant message SHALL send one completion
in its topic: its final text (cap-bounded ordered parts if oversized) when quiet (the default),
never repeating streamed text when verbose. A queued, delivered, refused, or uncertain identity
MUST NOT be resent. A turn without text or a legacy silent turn-end without final text uses the
fallback. One error message names the session; paired `agent/error` and turn-end errors produce one.

#### Scenario: Completion notifies once

- **WHEN** a root session completes a turn with an eligible final assistant message that this
  observer has not handled
- **THEN** exactly one completion carries that text in its topic

#### Scenario: Quiet completion carries the final assistant text

- **WHEN** a root session emits intermediate assistant text and then completes in a quiet topic
- **THEN** only one completion is sent and it carries the turn's final assistant text

#### Scenario: Oversized text is split

- **WHEN** the final text exceeds the configured cap
- **THEN** it is sent as ordered cap-bounded parts with no trim marker

#### Scenario: Oversized text is trimmed

- **WHEN** a single-message edit, approval, question, or notice exceeds the configured cap and cannot be split
- **THEN** it is trimmed and marked

#### Scenario: Delivered final text is not repeated

- **WHEN** a root session streams its final assistant text and then completes the turn
- **THEN** no additional completion message repeats that message

#### Scenario: Streamed final text is not repeated after switching to quiet

- **WHEN** a verbose topic streams the final assistant message, the owner sends `/quiet` before the
  turn ends, and then the turn ends
- **THEN** the completion sends no second copy of that assistant identity

#### Scenario: Unstreamed final text is delivered after switching to verbose

- **WHEN** a quiet topic suppresses the turn's assistant text, the owner sends `/verbose` before the
  turn ends, and then the turn ends
- **THEN** the completion sends the never-streamed final assistant text once

#### Scenario: Legacy silent turn-end without final text still completes

- **WHEN** a turn-end reports `notify: false` but carries no final assistant text (an older
  connector)
- **THEN** the topic receives one generic fallback completion and no assistant text is invented

#### Scenario: Refused final text is not replayed

- **WHEN** the final assistant message was refused while delivery was suspended and the turn completes
- **THEN** no completion message sends that text after resume

#### Scenario: Uncertain final text is not resent

- **WHEN** the final assistant message had an unknown transport outcome and the turn completes
- **THEN** no completion message resends that text

#### Scenario: Turn without text still notifies

- **WHEN** a root session completes a turn without assistant text
- **THEN** one fallback completion message marks the turn in its topic

#### Scenario: Paired failure is one message

- **WHEN** `agent/error` and a turn-end error report the same turn
- **THEN** one error message is sent

#### Scenario: Standalone error is one named message

- **WHEN** a turn-end error has no paired `agent/error`
- **THEN** exactly one error message names the session and carries the error

### Requirement: Remote input

Before prompt routing, the bridge SHALL classify a reply by its actionable marker: an open question
reply is an answer; a settled or expired reply is consumed with a notice and never becomes a
prompt. `/verbose` and `/quiet` in a session topic change its mode and are never prompts; other
topic text is a queued prompt. The General topic offers the panel, admits no bare text as a prompt,
ignores `/verbose` and `/quiet`, and serves existing commands; a topicless selection creates its
topic.

#### Scenario: Topic text reaches its session

- **WHEN** the owner writes text in a session's topic
- **THEN** the text is admitted to that session

#### Scenario: Verbose command is not a prompt

- **WHEN** the owner sends `/verbose` in a session topic
- **THEN** the topic switches to verbose streaming and no prompt is admitted to the session

#### Scenario: Quiet command is not a prompt

- **WHEN** the owner sends `/quiet` in a session topic
- **THEN** the topic switches to completion-only delivery and no prompt is admitted to the session

#### Scenario: Verbosity command outside a topic is ignored

- **WHEN** the owner sends `/verbose` or `/quiet` in the General topic
- **THEN** no prompt is admitted and no topic mode changes

#### Scenario: General-topic commands still work

- **WHEN** the owner sends `/sessions`, `/new`, or a `/new` idea in the General topic
- **THEN** the existing command is served as before

#### Scenario: Reply to a settled question is consumed

- **WHEN** the owner replies to a question message already answered in the GUI
- **THEN** no prompt is admitted, the session is not resumed, and a notice is sent

#### Scenario: General topic routes nothing

- **WHEN** the owner writes bare text in the General topic
- **THEN** no prompt is admitted and the panel is offered

#### Scenario: Selecting a cold session creates its topic

- **WHEN** the owner picks a session without a topic
- **THEN** its topic is created and linked

### Requirement: Assistant text streaming

In a verbose topic, every root-session `assistant/message` with string text blocks SHALL forward
its joined text while the turn runs, split into ordered parts over budget. In a quiet topic (the
default) intermediate assistant messages MUST NOT be sent; only the turn-end completion delivers
the final text. Each message is forwarded at most once by message identity (sequence for ID-less
events). Tool, result, command, and reasoning content MUST NOT be forwarded.

#### Scenario: Each assistant message is forwarded once

- **WHEN** a verbose topic's turn produces two assistant text messages that each fit one part and then ends
- **THEN** the topic receives exactly those two messages in event order and no additional completion text

#### Scenario: Quiet topic streams nothing before the turn ends

- **WHEN** a quiet topic's turn produces two assistant text messages before the turn ends
- **THEN** neither message is sent while the turn runs, and the turn-end completion sends only the final text once

#### Scenario: Duplicate event is ignored

- **WHEN** the same assistant message event is observed twice
- **THEN** its ordered message(s) are sent once for that identity

#### Scenario: Repeated identity before turn end is not re-sent

- **WHEN** a turn observes message A, message B, and message A again before it ends
- **THEN** the topic receives A and B once each and the completion sends no third message

#### Scenario: Tool and reasoning payloads stay private

- **WHEN** an assistant message contains text, a tool call, reasoning, and more text
- **THEN** the two text blocks arrive in order and no tool or reasoning payload is sent

#### Scenario: Identity namespaces do not collide

- **WHEN** an ID-less event at sequence 7 and a message with the explicit id `seq:7` are observed
- **THEN** both are forwarded as distinct messages

#### Scenario: Archived session stops streaming

- **WHEN** a session's topic is archived and the session later emits assistant text
- **THEN** no message is sent for it

#### Scenario: Closed turn stays closed

- **WHEN** a turn's end was handled and a late duplicate message or a repeated end arrives
- **THEN** no message and no completion is sent again for that turn

#### Scenario: Older turn end keeps newer activity

- **WHEN** turn two starts while turn one's send is held and turn one then ends
- **THEN** turn two's open state, typing, and working marker remain until turn two ends

#### Scenario: Overlapping turns stay independent

- **WHEN** turn one and turn two are both open, turn two ends first, and turn one then ends
- **THEN** turn two's activity is cleared on its own end, and turn one's completion is still sent
  exactly once below the watermark

#### Scenario: Older turn end syncs a title

- **WHEN** an older turn ends while a newer turn is still open and the host supplied a new title
- **THEN** the title edit uses the newer turn's working marker

### Requirement: Owner-message echo

In a verbose topic, the bridge SHALL forward each direct root-session owner `user/message` with
string text exactly once as one HTML Telegram message:
`<blockquote>You: <escaped text></blockquote>`. A quiet topic (the default) MUST NOT echo direct GUI
prompts. The bridge skips bridge-origin requests, commands, non-direct sources, suspended delivery,
and archived topics; skipped echoes are never replayed.

#### Scenario: A GUI prompt is quoted once

- **WHEN** the owner sends a prompt from the Web GUI into a root session whose topic is verbose
- **THEN** the session's topic receives one new message whose HTML body is
  `<blockquote>You: <escaped prompt></blockquote>` with `parse_mode: HTML`

#### Scenario: Quiet topic does not echo a GUI prompt

- **WHEN** the owner sends a prompt from the Web GUI into a root session whose topic is quiet
- **THEN** no `You:` message is sent, and the topic receives only the turn's final completion

#### Scenario: An echo costs one group-queue slot

- **WHEN** a direct GUI prompt is forwarded
- **THEN** it occupies one slot of the shared group queue

#### Scenario: Owner text stays literal

- **WHEN** a GUI prompt contains `<b>`, `&`, or `**markers**`
- **THEN** those characters are displayed literally inside the quote and never become entities or
  formatting from the owner text

#### Scenario: A Telegram-admitted prompt is not echoed

- **WHEN** the bridge admits a topic prompt from Telegram and DSH records the user message
- **THEN** no `You:` echo is sent for that prompt, because its request identity is in the bridge's
  reserved namespace

#### Scenario: A bridge command is not echoed

- **WHEN** the owner sends `/start`, `/stop`, `/sessions`, or `/new`, including the idea prompt a
  `/new` handler admits
- **THEN** no echo is sent for the command or for the handler's prompt

#### Scenario: A non-direct user message is not echoed

- **WHEN** a user message is a retry, a question reply, or a tool result
- **THEN** no echo is sent

#### Scenario: Subagent and fork sessions stay silent

- **WHEN** a subagent or fork child records a user message
- **THEN** no topic and no echo are produced

#### Scenario: A suspended echo is refused

- **WHEN** a direct GUI prompt is observed while delivery is suspended
- **THEN** no message is sent, one warning is recorded, the prompt is marked refused, and a later
  resume sends nothing for it

#### Scenario: An archived topic receives no echo

- **WHEN** a direct GUI prompt is observed for a session whose topic is archived
- **THEN** no message is sent and the archive remains unchanged

#### Scenario: A duplicate event produces one echo

- **WHEN** the same direct user message is observed twice
- **THEN** exactly one quoted message is sent

#### Scenario: Echo order is preserved

- **WHEN** one verbose turn produces the owner prompt and an assistant message
- **THEN** the quote is delivered before the assistant text

#### Scenario: An oversized echo is trimmed with a closed quote

- **WHEN** the visible owner text exceeds the configured cap
- **THEN** the message is trimmed and marked, and the `<blockquote>` is closed

#### Scenario: Rejected HTML falls back to plain text

- **WHEN** Telegram rejects the quoted message's entities
- **THEN** one plain `You: <text>` message is retried through the normal group queue without the
  quote tags
