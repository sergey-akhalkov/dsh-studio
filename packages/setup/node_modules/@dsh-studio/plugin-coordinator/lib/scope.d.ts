/**
 * The coordinator agent's scoped composition: a board-aware prompt context and
 * a guard that denies `ask_user_question`. Registering through the coordinator
 * Agent's own scoped context keeps both contributions off every other Session.
 */
/** The scoped context seam an Agent setup callback receives. */
export interface CoordinatorScope {
    readonly systemPrompt: {
        context(context: {
            readonly name: string;
            readonly order: number;
            readonly text: () => string;
        }): unknown;
    };
    readonly tools: {
        guard(guard: (execution: {
            readonly name: string;
        }) => string | undefined): unknown;
    };
}
/** The prompt context name, unique among global and agent-scoped contexts. */
export declare const COORDINATOR_PROMPT_NAME = "dsh-studio-coordinator";
/** The prompt context placement order. */
export declare const COORDINATOR_PROMPT_ORDER = 50;
/** The tool the coordinator must never call. */
export declare const ASK_USER_QUESTION = "ask_user_question";
/** The guard's denial reason for a coordinator question attempt. */
export declare const COORDINATOR_QUESTION_REFUSAL = "The coordinator decides autonomously and must not ask the user a question.";
/** The text the coordinator prompt context renders on every assembly. */
export declare function coordinatorPromptText(options: {
    readonly workspace: string;
    readonly workspaceLabel: string;
    readonly number: number;
    readonly boardText: () => string;
}): () => string;
/**
 * Register the coordinator prompt context and the scoped question guard on an
 * Agent setup scope. A host without a prompt or tool service stays inert.
 */
export declare function installCoordinatorScope(scope: CoordinatorScope, options: {
    readonly workspace: string;
    readonly workspaceLabel: string;
    readonly number: number;
    readonly boardText: () => string;
}): void;
