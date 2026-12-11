# Design

## Context

DSH already gives a root Session a chat, a sidebar row, an archive lifecycle, and a resumable identity. The Host can create and resume Sessions, observe turn boundaries, and deliver agent notices. Workflows already registers a decoration in `sidebar.session.row.leading`. The new plugin can use these surfaces while keeping workspace coordination state independent of any one chat transcript.

## Goals / Non-Goals

**Goals.** Give live roots in one workspace a common place to resolve coordination questions. Preserve the outcome across coordinator replacement and Host restart. Let the user identify the coordinator, inspect its work, and supply a constraint through ordinary chat.

**Non-goals.** Cross-Host arbitration, direct subagent participation, enforcement of general write permissions, coordinator approval of destructive actions, and a dedicated management UI are outside this design.

## Decisions

### Use a root Session and the stock chat

Create the coordinator with `ctx.agents.create`, setting `CreateAgentOptions.meta.cwd` to the workspace and omitting a parent. Resume an eligible coordinator with `ctx.agents.resume`. Set its title with `ctx.sessionTitle.rename` and pin it with `ctx.workspaceRegistry.pinSession`. The board associates its Session ID with the workspace and coordinator number. A title alone does not establish that identity.

A right panel would give the user a second place to look for a conversation already available in Chat. A forked chat would carry one participant's transcript into a role that needs the shared board. A literal subagent tree would give one root ownership of a coordinator that serves several independent roots.

### Separate the decision from its delivery

At the escalation tool boundary, use `ctx.subagents.rootOf` and Host Session state to verify that the caller is a live root. Resolve the workspace from the caller. Count live participating roots in that workspace and Host, excluding the coordinator itself. If the caller has no peer, return `no peers` without opening a topic or prompting the user.

For an eligible escalation, the plugin records the topic and handles fan-out to the relevant roots. Use a custom user-message source for coordination notices so a root can distinguish them from text typed by the user. Follow the agent-notice pattern in `packages/plugin-goal-continuity`: use `agent.followup` for an idle root and `agent.inject` for a root already working.

The coordinator reads the board, prioritizes topics, and publishes decisions through the plugin. The plugin records the outcome, applies any change to its lease table, and delivers notices to the affected roots. A decision can inform the acting Session's work. Only the acting Session's own approval path can authorize a destructive action.

### Keep the board in a Host storage domain

Use `ctx.storageDomain` for the board. The records needed for recovery are:

| Record | Contents needed after restart or handover |
| --- | --- |
| Managers | Workspace, coordinator Session ID and number, current or retired status, coordinated roots, and lifecycle state needed to evaluate rotation |
| Topics | Workspace, asking root, question, opening time, and open or closed status |
| Messages and decisions | Topic contributions, published outcome, and reason when the plugin used the fallback |
| Claims and leases | Resource, claiming root, and current holder or lease state |

Serialize manager selection per workspace. When closing a topic, check that it is still open and that a publishing coordinator is still current. Record the decision and corresponding lease outcome consistently before notifying roots. Concurrent escalations must resolve to one manager, and a late answer must not replace a recorded fallback.

After a Host restart, read the board before selecting a manager or processing deadlines. Use the original opening time for an unanswered topic. Desktop and a separately running web daemon each coordinate the Sessions visible in their own Host.

### Rotate at a quiet point unless a hard limit is reached

A workspace has at most one current coordinator at a time. A generation turns over when none of its coordinated roots is live. Evaluate context pressure with `ctx.tokenMeter.contextPressure`, turn count with `ctx.agents.turnBoundaryOf(session).lastTurn`, and idle time and consecutive failures from manager activity.

| Condition under the default configuration | Action |
| --- | --- |
| Manager is live or resumable, user has not archived it, pressure is below 60%, turns are below 40, and no other rotation condition applies | Reuse the same Session ID. |
| Pressure reaches 60%, turns reach 40, idle time reaches 120 minutes, or the generation turns over | Rotate at a quiet point, when there are no open topics. |
| Pressure reaches 85% or the manager fails twice consecutively | Rotate immediately, including while topics are open. |
| User has archived the manager | Exclude it from reuse or resume. An eligible escalation requiring a manager gets a successor. |

The successor is a fresh, pinned root titled `Coordinator · <workspace> · #N`, using the next coordinator number. Give it the durable board, including outstanding topics, their original deadlines, and current holders. Do not copy the predecessor's transcript. Retirement leaves the predecessor readable and does not auto-archive it.

### Resolve unanswered topics without waiting for the user

Use `ctx.systemPrompt.context` to give the coordinator its role, the board, and instructions to decide without initiating a conversation with the user. Deny `ask_user_question` for the coordinator agent with `ctx.tools.guard`. The user can type into its chat at any time. Treat that input as an external constraint on the work, without turning a reply into a prerequisite.

At 30 minutes unanswered, or as soon as the coordinator is unavailable or failing for a topic, the plugin closes that topic itself. The current holder keeps the resource. The asker continues without it. Write scope cannot expand, and a tie preserves the status quo. Record the reason and deliver the outcome through the same notice path as a manager decision. The two-failure threshold governs manager replacement; a topic whose manager is already unavailable does not wait for a second failure.

### Identify the coordinator in the existing leading cell

Follow the slot registration in `packages/plugin-workflows/src/client/index.tsx` and the Client package shape in `packages/plugin-worktrees/src/client/index.tsx`. Look up coordinator identity by the row's Session ID. For an idle coordinator, render `IconUsersOutlineRegular` from `@deepseek-ai/dsh-client-ui-primitives` at 14 px in the existing 16 px leading cell, using `var(--dsw-alias-label-tertiary)`. Give the mark the accessible name and tooltip `Coordinator session` through the Client locale service.

The icon depicts a person with a second person behind them, which fits a Session coordinating several roots. The icon set has no briefcase. Use one icon with no background, badge, chip, or emoji prefix. Contribute nothing to an ordinary Session's row, so the shell can show its state dot or an existing decoration. Let the shell replace the coordinator icon with its stock spinner while the Session works.

## Risks / Trade-offs

- **Token use and latency** → Each coordinator decision costs an LLM turn. On-demand creation and the `no peers` path avoid that cost for a lone root.
- **Cold resume and pressure calibration** → Resume can be costly. The 60% and 85% pressure thresholds are initial configuration defaults. Exercise cold resume and both boundaries during acceptance before tuning them.
- **Limited authority** → The lease table has an enforceable holder within the plugin. Other advice relies on participating roots, and destructive actions still require the acting Session's approval.
- **Limited visibility** → Subagents reach the coordinator through their root. Sessions in another Host cannot contribute claims or receive notices on this board.

## Migration Plan

Ship the package and its complete defaults through the existing setup generator. Existing Sessions need no transcript or title migration. An eligible escalation creates the first coordinator. The setup row can be disabled through the existing profile mechanism without deleting coordinator chats or board records.
