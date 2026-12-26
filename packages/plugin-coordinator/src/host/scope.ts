/**
 * The coordinator agent's scoped composition: a board-aware prompt context and
 * a guard that denies `ask_user_question`. Registering through the coordinator
 * Agent's own scoped context keeps both contributions off every other Session.
 */

/** The scoped context seam an Agent setup callback receives. */
export interface CoordinatorScope {
  readonly systemPrompt: {
    context(context: {
      readonly name: string
      readonly order: number
      readonly text: () => string
    }): unknown
  }
  readonly tools: {
    guard(guard: (execution: { readonly name: string }) => string | undefined): unknown
  }
}

/** The prompt context name, unique among global and agent-scoped contexts. */
export const COORDINATOR_PROMPT_NAME = 'dsh-studio-coordinator'

/** The prompt context placement order. */
export const COORDINATOR_PROMPT_ORDER = 50

/** The tool the coordinator must never call. */
export const ASK_USER_QUESTION = 'ask_user_question'

/** The guard's denial reason for a coordinator question attempt. */
export const COORDINATOR_QUESTION_REFUSAL =
  'The coordinator decides autonomously and must not ask the user a question.'

/** The text the coordinator prompt context renders on every assembly. */
export function coordinatorPromptText(options: {
  readonly workspace: string
  readonly workspaceLabel: string
  readonly number: number
  readonly boardText: () => string
}): () => string {
  const header = [
    `You are the workspace coordinator for ${options.workspaceLabel} (${options.workspace}), coordinator #${options.number}.`,
    'Live root Sessions in this workspace escalate coordination questions to you through the `coordinator` tool. The plugin records your decisions and delivers them to the affected roots.',
    '',
    'Rules:',
    '- Decide autonomously and publish every outcome yourself. Never ask the user a question, never wait for a user reply, and never start a conversation with the user; `ask_user_question` is denied for you.',
    '- A message the user types into this chat is an external constraint on the work. Take it into account and continue without requesting an answer.',
    '- Prioritize open topics by their opening time and the resource at stake. Publish one outcome per topic with the `coordinator` tool: action `decide`, the `topicId`, an optional `holder` for a disputed resource, and a short `outcome`.',
    '- Decisions and recorded holders are advisory and do not block other roots from acting. A coordination decision never authorizes a destructive action; that approval remains with the acting Session.',
    "- On a tie with no clear winner, keep the current holder or leave the resource unassigned, and never expand a root's write scope.",
    '- The board below is local to this Host and current as of this turn.',
    '',
    'Board:',
  ].join('\n')
  return () => `${header}\n${options.boardText()}`
}

/**
 * Register the coordinator prompt context and the scoped question guard on an
 * Agent setup scope. A host without a prompt or tool service stays inert.
 */
export function installCoordinatorScope(
  scope: CoordinatorScope,
  options: {
    readonly workspace: string
    readonly workspaceLabel: string
    readonly number: number
    readonly boardText: () => string
  },
): void {
  try {
    scope.systemPrompt.context({
      name: COORDINATOR_PROMPT_NAME,
      order: COORDINATOR_PROMPT_ORDER,
      text: coordinatorPromptText(options),
    })
  } catch {
    // A scope that cannot carry prompt text still coordinates through the board.
  }
  try {
    scope.tools.guard((execution) =>
      execution.name === ASK_USER_QUESTION ? COORDINATOR_QUESTION_REFUSAL : undefined,
    )
  } catch {
    // A scope that cannot carry a guard still records and delivers decisions.
  }
}
