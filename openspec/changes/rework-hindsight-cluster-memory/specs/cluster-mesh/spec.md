# Spec Delta

## MODIFIED Requirements

### Requirement: Telegram bridge compatibility through shared core

The Telegram bridge SHALL use the shared mesh transport, leadership and node adapter while retaining its Hub state machine, topics, outbox and enrollment policy. Raft leader election and lease fencing stay unchanged for control-plane operations. Capability-scoped emergency Hub ownership after timeout at any voter count is the limited exception and grants no Raft authority; shared core MUST NOT require Telegram credentials.

#### Scenario: Existing Telegram mesh behavior

- **WHEN** the Telegram bridge runs on the shared core with its existing configuration
- **THEN** its single bot consumer under normal quorum, topics, approvals, failover, and automatic or static enrollment behave as before

#### Scenario: Shared core without Telegram

- **WHEN** the shared mesh core is used by remote agents on a cluster with no Telegram plugin
- **THEN** transport, leadership and node adapter operations work without any Telegram token or Telegram state

#### Scenario: Emergency Hub capability exception

- **WHEN** a Telegram bridge activates an emergency Hub without a Raft majority at any voter count
- **THEN** shared-core quorum and lease fencing remain strict for control-plane operations and only the Telegram Hub capability uses the emergency ownership policy

#### Scenario: Raft control-plane fencing stays strict

- **WHEN** an emergency Hub owner attempts a membership, trust, owner-proof, or orchestration mutation without a Raft majority
- **THEN** shared-core rejects the mutation
