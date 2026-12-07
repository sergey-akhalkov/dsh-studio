# Spec Delta

## MODIFIED Requirements

### Requirement: Rate-limited delivery

Every new message SHALL share a group-wide budget that respects Telegram's group limit of about
twenty messages per minute and its short-term per-chat spacing, honoring `retry_after`. One
assistant identity over the configured cap SHALL be delivered as one or more ordered messages, one
rate-budget slot per part, and ordinary text MUST NOT carry the trim marker; only a single-message
edit, approval, question, or notice that cannot be split keeps the bounded trim behavior. Typing
actions, topic-name edits, message edits, and topic creation are not messages: they MUST NOT
reserve a message slot, MUST stay in the same per-group FIFO queue, and MUST still wait for an
explicit Telegram `retry_after` deadline. An interactive reply — a command outcome, the session
panel, a `/new` confirmation, a question or approval card, or a question notice — SHALL take
precedence in that queue over streamed assistant text, owner echoes, and imported history, while
still consuming one message slot. Interactive replies SHALL keep their own arrival order among
themselves.

#### Scenario: Sustained burst stays within the group limit

- **WHEN** many completions and split parts arrive across topics in one minute
- **THEN** each message and each part occupies one rate-budget slot, spread within the group limit

#### Scenario: Quiet operations never starve messages

- **WHEN** typing refreshes and topic renames queue between assistant messages
- **THEN** the messages keep their 3 s spacing and the quiet operations add no message slot

#### Scenario: 429 is honored

- **WHEN** Telegram answers with a retry delay
- **THEN** the queue waits before the next send, and quiet operations wait too

#### Scenario: An interactive reply jumps the queue

- **WHEN** a command outcome is queued while streamed assistant text waits
- **THEN** the outcome takes the first free message slot ahead of that text; a job already holding
  its slot keeps it

#### Scenario: Interactive replies keep their arrival order

- **WHEN** a question card and an approval card are queued while streamed text waits
- **THEN** both cards precede the text and arrive in the order they were queued
